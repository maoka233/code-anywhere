import {lstatSync,realpathSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {resolve,relative,join,dirname,basename,sep} from 'node:path';
import type {Config} from './config.js';
import {claudeFileReference} from './file-references.js';
import type {Store} from './store.js';

export type ManagedKind='native'|'upload';
export interface ManagedCandidate {path:string;kind:ManagedKind;owner:string;fingerprint:string;bytes:number}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const terminalStates="'queued','starting','running','retrying','waiting_for_user','cancelling'";

/** Only regular files strictly inside this application's managed storage.
 * No recursive removal, symlinks, user workspace files, source uploads or
 * external native sessions. A deletion is queued only after user confirmation.
 */
export function ownedCandidate(config:Config,path:string,kind:ManagedKind,owner:string):ManagedCandidate|null {
  const root=resolve(config.dataDir,kind==='native'?'sessions':'uploads'),full=resolve(path),rel=relative(root,full);
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||rel.startsWith(sep))throw Error('outside_managed_storage');
  const parts=rel.split(sep);
  if(kind==='upload'&&(parts.length!==2||!uuid.test(parts[0])))throw Error('unrecognized_upload_location');
  if(kind==='native'&&(parts.length!==1||!full.endsWith('.jsonl')))throw Error('unrecognized_session_location');
  try {
    if(lstatSync(root).isSymbolicLink())throw Error('symlink_not_owned');
    let parent=root;
    for(const part of parts){parent=join(parent,part);const st=lstatSync(parent);if(st.isSymbolicLink())throw Error('symlink_not_owned');}
    const st=lstatSync(full);if(!st.isFile())throw Error('not_a_regular_file');
    const realRoot=realpathSync(root);if(dirname(realpathSync(full))!==(kind==='native'?realRoot:join(realRoot,parts[0])))throw Error('managed_parent_changed');
    return {path:full,kind,owner,fingerprint:JSON.stringify([String(st.dev),String(st.ino),st.size,st.mtimeMs]),bytes:st.size};
  }catch(e:any){if(e.code==='ENOENT')return null;throw e;}
}

/** Invoke inside the same transaction that retires the application's session.
 * An interrupted process leaves exact file identities for bounded later retry.
 */
export function enqueueOwnedFiles(store:Store,owner:string,files:ManagedCandidate[],preserved=0){
  store.exec('INSERT OR IGNORE INTO deletion_storage VALUES(?,?,?,?,?,?)',owner,0,0,preserved,0,Date.now());
  for(const f of files)store.exec('INSERT OR IGNORE INTO managed_file_cleanup VALUES(?,?,?,?,?,?,?,?,?)',f.path,f.kind,owner,f.fingerprint,f.bytes,0,null,Date.now(),Date.now());
}
export function deletionStorage(store:Store,owner:string){
  const r=store.one<any>('SELECT * FROM deletion_storage WHERE session_id=?',owner);
  const pending=Number(store.one<any>('SELECT COUNT(*) n FROM managed_file_cleanup WHERE owner_id=?',owner)?.n||0);
  return {complete:!!r&&pending===0,pendingFiles:pending,removedFiles:Number(r?.removed_files||0),removedBytes:Number(r?.removed_bytes||0),preservedFiles:Number(r?.preserved_files||0),missingFiles:Number(r?.missing_files||0)};
}
export function stillReferenced(store:Store,path:string,kind:ManagedKind){
  if(kind==='native')return !!store.one('SELECT id FROM sessions WHERE pi_path=?',path);
  if(store.one('SELECT id FROM uploads WHERE path=?',path)||claudeFileReference(store,path))return true;
  const encoded=JSON.stringify(path).slice(1,-1);
  for(const s of store.all<{pi_path:string}>('SELECT pi_path FROM sessions')){
    let raw='';try{raw=readFileSync(s.pi_path,'utf8');}catch(e:any){if(e.code!=='ENOENT')throw Error('reference_check_failed');}
    if(raw.includes(path)||raw.includes(encoded))return true;
  }
  for(const p of store.all<{payload:string}>('SELECT payload FROM native_run_payloads'))if(p.payload.includes(path)||p.payload.includes(encoded))return true;
  return false;
}
/** Metadata-only status. Failure is pending, never represented as successful deletion. */
export function cleanQueuedFiles(config:Config,store:Store,owner?:string,limit=32){
  const result={removedFiles:0,removedBytes:0,missingFiles:0,preservedFiles:0,pendingFiles:0,deferred:false};
  if(store.one(`SELECT id FROM runs WHERE state IN (${terminalStates}) LIMIT 1`)){result.deferred=true;return result;}
  const rows=store.all<any>('SELECT * FROM managed_file_cleanup'+(owner?' WHERE owner_id=?':'')+' ORDER BY updated_at,path LIMIT ?',...(owner?[owner]:[]),limit);
  for(const row of rows){
    try {
      if(!store.one('SELECT id FROM deleted_sessions WHERE id=?',row.owner_id))throw Error('deletion_receipt_missing');
      if(stillReferenced(store,row.path,row.kind)){
        store.transaction(()=>{store.exec('UPDATE deletion_storage SET preserved_files=preserved_files+1,updated_at=? WHERE session_id=?',Date.now(),row.owner_id);store.exec('DELETE FROM managed_file_cleanup WHERE path=?',row.path);});result.preservedFiles++;continue;
      }
      const current=ownedCandidate(config,row.path,row.kind,row.owner_id);
      if(current&&current.fingerprint!==row.fingerprint)throw Error('file_changed_after_confirmation');
      if(current)unlinkSync(current.path);
      if(row.kind==='upload'){
        // rmdir only succeeds for the one now-empty UUID upload directory.
        try{rmdirSync(dirname(row.path));}catch{/* Empty-directory removal is best effort; file outcome remains exact. */}
      }
      store.transaction(()=>{store.exec('UPDATE deletion_storage SET removed_files=removed_files+?,removed_bytes=removed_bytes+?,missing_files=missing_files+?,updated_at=? WHERE session_id=?',current?1:0,current?current.bytes:0,current?0:1,Date.now(),row.owner_id);store.exec('DELETE FROM managed_file_cleanup WHERE path=?',row.path);});
      if(current){result.removedFiles++;result.removedBytes+=current.bytes;}else result.missingFiles++;
    }catch(e:any){
      const allowed=['outside_managed_storage','unrecognized_upload_location','unrecognized_session_location','symlink_not_owned','not_a_regular_file','managed_parent_changed','reference_check_failed','deletion_receipt_missing','file_changed_after_confirmation'];
      const reason=allowed.includes(e.message)?e.message:['EACCES','EPERM','EBUSY','EIO'].includes(e.code)?e.code:'cleanup_failed';
      store.exec('UPDATE managed_file_cleanup SET attempts=attempts+1,error_code=?,updated_at=? WHERE path=?',reason,Date.now(),row.path);result.pendingFiles++;
    }
  }
  return result;
}
