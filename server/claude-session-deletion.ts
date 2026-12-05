import {deleteSession,getSessionInfo} from '@anthropic-ai/claude-agent-sdk';
import {lstatSync,readdirSync,realpathSync,unlinkSync,rmdirSync} from 'node:fs';
import {join,resolve,dirname,relative,sep} from 'node:path';
import {homedir} from 'node:os';
import {piFileReference} from './file-references.js';
import {hash} from './store.js';
import {HttpError} from './manager.js';
import type {ClaudeChats} from './claude-chat.js';
import type {DeletePreview,DeleteReceipt} from '../shared/session-actions.js';

export interface NativeSessionFiles {
 info(id:string,cwd:string):Promise<{lastModified:number;fileSize?:number}|undefined>;
 remove(id:string,cwd:string):Promise<void>;
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nativeFiles:NativeSessionFiles={info:(id,dir)=>getSessionInfo(id,{dir}),remove:(id,dir)=>deleteSession(id,{dir})};
interface Candidate {key:string;kind:'upload'|'native';stamp:string;bytes:number;cwd?:string;root?:string;}
interface CleanupRow extends Candidate {owner:string;state:string;error:string|null;}
const nativeRoot=()=>resolve(process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude'));
const stamp=(info:{lastModified:number;fileSize?:number}|undefined)=>JSON.stringify(info?[info.lastModified,info.fileSize??null]:null);

/** The UI record and exact cleanup intent commit together. The official SDK
 * removes only the selected native transcript and its subagent transcripts.
 * Projects, settings, credentials and unrelated native sessions are untouched.
 */
export class ClaudeSessionDeletion {
 cleaning:Promise<void>|null=null;
 constructor(public service:ClaudeChats,public native:NativeSessionFiles=nativeFiles){
  service.store.db.exec(`CREATE TABLE IF NOT EXISTS deleted_claude_chats(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,deleted_at INTEGER NOT NULL,revision TEXT NOT NULL,native_id TEXT,preserved INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS claude_chat_cleanup(owner TEXT NOT NULL,key TEXT NOT NULL,kind TEXT NOT NULL,stamp TEXT NOT NULL,bytes INTEGER NOT NULL,cwd TEXT,root TEXT,state TEXT NOT NULL,error TEXT,PRIMARY KEY(owner,key));`);
 }
 private legacy(){return !!this.service.store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='claude_terminals'");}
 private sharedNative(id:string,nativeId:string,excluding:ReadonlySet<string>=new Set([id])){
  const store=this.service.store;
  return store.all<{id:string}>('SELECT id FROM claude_chats WHERE native_id=?',nativeId).some(r=>!excluding.has(r.id))||store.all<{session_id:string}>('SELECT session_id FROM claude_chat_versions WHERE native_id=?',nativeId).some(r=>!excluding.has(r.session_id));
 }
 private sharedUpload(id:string,path:string,excluding:ReadonlySet<string>=new Set([id])){
  const store=this.service.store;
  for(const table of ['claude_chat_uploads','uploads'])if(store.all<{session_id:string}>('SELECT session_id FROM '+table+' WHERE path=?',path).some(r=>!excluding.has(r.session_id)))return true;
  const encoded=JSON.stringify(path).slice(1,-1);
  for(const table of ['claude_chat_messages','claude_chat_versions'])if(store.all<{session_id:string}>('SELECT session_id FROM '+table+' WHERE instr(data,?)>0 OR instr(data,?)>0',path,encoded).some(r=>!excluding.has(r.session_id)))return true;
  return piFileReference(store,path,excluding);
 }
 private file(path:string):Candidate|null{
  const root=resolve(this.service.config.dataDir,'claude-chat-uploads'),full=resolve(path),parts=relative(root,full).split(sep);
  if(parts.length!==2||!uuid.test(parts[0])||!parts[1]||parts[1]==='..')throw Error('outside_managed_uploads');
  try{
   for(const p of [root,join(root,parts[0]),full])if(lstatSync(p).isSymbolicLink())throw Error('symlink_not_owned');
   if(dirname(realpathSync(full))!==join(realpathSync(root),parts[0]))throw Error('managed_parent_changed');
   const st=lstatSync(full);if(!st.isFile())throw Error('not_a_regular_file');
   return {key:full,kind:'upload',bytes:st.size,stamp:JSON.stringify([String(st.dev),String(st.ino),st.size,st.mtimeMs])};
  }catch(e:any){if(e.code==='ENOENT')return null;throw e;}
 }
 async plan(id:string,excluding:ReadonlySet<string>=new Set([id])){
  const service=this.service,s=service.row(id),store=service.store;
  const candidates:Candidate[]=[],shared:string[]=[],outside:string[]=[];
  const uploads=store.all<{path:string}>('SELECT path FROM claude_chat_uploads WHERE session_id=?',id);
  // Include this session's unattached upload copies, not just message references.
  const dir=join(service.config.dataDir,'claude-chat-uploads',id);
  try{if(lstatSync(dir).isSymbolicLink())outside.push(dir);else for(const name of readdirSync(dir))uploads.push({path:join(dir,name)});}catch(e:any){if(e.code!=='ENOENT')throw new HttpError(409,'无法核对会话附件，未删除任何记录');}
  for(const path of new Set(uploads.map(f=>resolve(f.path)))){
   if(this.sharedUpload(id,path,excluding)){shared.push(path);continue;}
   try{const f=this.file(path);if(f)candidates.push(f);}catch(e:any){if(['outside_managed_uploads','symlink_not_owned','managed_parent_changed','not_a_regular_file'].includes(e.message))outside.push(path);else throw new HttpError(409,'无法读取附件状态，请稍后重新核对');}
  }
  let nativeStamp:string|null=null;
  const nativeIds=new Set([s.native_id,...store.all<{native_id:string|null}>('SELECT native_id FROM claude_chat_versions WHERE session_id=?',id).map(v=>v.native_id)].filter((v):v is string=>!!v));
  for(const op of store.all<{result:string|null}>("SELECT result FROM claude_chat_ops WHERE session_id=? AND kind='rewind' AND result IS NOT NULL",id)){try{const fork=JSON.parse(op.result!).nativeForkId;if(typeof fork==='string'&&uuid.test(fork))nativeIds.add(fork);}catch{}}
  for(const nativeId of nativeIds){
   if(!uuid.test(nativeId))outside.push('native:'+nativeId);
   else if(this.sharedNative(id,nativeId,excluding))shared.push('native:'+nativeId);
   else{
    let info;try{info=await this.native.info(nativeId,store.workspace(s.workspace_id)!.path);}catch{throw new HttpError(409,'无法核对原生 Claude 历史，未删除任何记录');}
    nativeStamp=stamp(info);
    candidates.push({key:nativeId,kind:'native',stamp:nativeStamp,bytes:info?.fileSize||0,cwd:store.workspace(s.workspace_id)!.path,root:nativeRoot()});
   }
  }
  return {s,candidates,shared,outside,nativeStamp};
 }
 async preview(id:string):Promise<DeletePreview>{
  const service=this.service,r=service.runtimes.get(id);if(r)service.flush(id,r);
  const plan=await this.plan(id),s=service.row(id),store=service.store;
  const runs=store.all('SELECT id,state,started_at,ended_at,last_activity FROM claude_chat_runs WHERE session_id=? ORDER BY started_at,id',id);
  const uploads=store.all('SELECT id,path FROM claude_chat_uploads WHERE session_id=? ORDER BY id',id);
  const background=service.background(id),legacyBusy=s.native_id&&this.legacy()&&store.one("SELECT id FROM claude_terminals WHERE native_id=? AND state<>'exited'",s.native_id);
  const reason=service.history.busy.has(id)?'历史正在切换，请稍后':service.active(id)?'请先结束或停止任务，再删除会话':background?'仍有后台任务或状态待核对，请先在任务面板处理':legacyBusy?'原生执行者尚未确认退出，请先结束任务':service.deleting.has(id)?'会话正在删除，请稍后':undefined;
  return {id,title:s.title,archived:!!s.archived,revision:hash(JSON.stringify([s,runs,uploads,plan.candidates,plan.shared,plan.outside,store.one('SELECT data,tasks FROM claude_chat_meta WHERE session_id=?',id)])),runCount:runs.length,attachmentCount:uploads.length,branchCount:0,canDelete:!reason,reason,storagePolicy:'remove-exclusive-managed-files',cleanupFiles:plan.candidates.length,cleanupBytes:plan.candidates.reduce((n,f)=>n+f.bytes,0),sharedFiles:plan.shared.length,outsideManagedFiles:plan.outside.length};
 }
 receipt(id:string,duplicate=false):DeleteReceipt{
  const s=this.service.store,d=s.one<any>('SELECT * FROM deleted_claude_chats WHERE id=?',id);if(!d)throw new HttpError(404,'删除记录不存在');
  const rows=s.all<CleanupRow>('SELECT * FROM claude_chat_cleanup WHERE owner=?',id),pending=rows.filter(r=>r.state==='pending');
  const cleanup={complete:pending.length===0,pendingFiles:pending.length,removedFiles:rows.filter(r=>r.state==='removed').length,removedBytes:rows.filter(r=>r.state==='removed').reduce((n,r)=>n+r.bytes,0),preservedFiles:d.preserved+rows.filter(r=>r.state==='preserved').length,missingFiles:rows.filter(r=>r.state==='missing').length};
  return {id,deleted:true,duplicate,retainedNativeFiles:!cleanup.complete||cleanup.preservedFiles>0,preservedBranches:0,cleanup};
 }
 async remove(id:string,b:{operation_id:string;confirmed:true;expected_revision:string}):Promise<DeleteReceipt>{
  const service=this.service,store=service.store;
  // Share admission with send(), so an asynchronous worker launch cannot race deletion.
  return service.serial('send-admission',()=>service.serial(id,async()=>{
   const prior=store.one<any>('SELECT * FROM deleted_claude_chats WHERE id=? OR operation_id=?',id,b.operation_id);
   if(prior){if(prior.id!==id)throw new HttpError(409,'相同操作编号不能删除其他会话');await this.clean();return this.receipt(id,true);}
   if(store.one('SELECT id FROM claude_chat_ops WHERE id=?',b.operation_id))throw new HttpError(409,'操作编号已用于其他请求');
   store.assertWorkspaceMutable(service.row(id).workspace_id);
   const p=await this.preview(id);if(!p.canDelete)throw new HttpError(409,p.reason!);if(p.revision!==b.expected_revision)throw new HttpError(409,'会话已经变化，请重新核对后删除');
   service.deleting.add(id);
   try{
    const r=service.runtimes.get(id);
    if(r){await r.ready.catch(()=>{});try{await service.release(id,r);}catch{if(r.driver.alive)service.runtimes.set(id,r);throw new HttpError(409,'Claude 执行器退出尚未确认，未删除会话');}if(r.driver.alive){service.runtimes.set(id,r);throw new HttpError(409,'Claude 执行器尚未退出，未删除会话');}}
    const plan=await this.plan(id);service.events.flush();
    store.transaction(()=>this.retire(id,b.operation_id,b.expected_revision,plan));
    service.events.publish(null,null,'claude_session_deleted',{id},true);service.events.publish(null,null,'claude_sessions_changed',{},true);
    await this.clean();return this.receipt(id);
   }finally{service.deleting.delete(id);}
  }));
 }
 /** Caller commits all metadata together; cleanup happens after that commit. */
 retire(id:string,operationId:string,revision:string,plan:Awaited<ReturnType<ClaudeSessionDeletion['plan']>>){
  const store=this.service.store;
     for(const f of plan.candidates)store.exec('INSERT INTO claude_chat_cleanup VALUES(?,?,?,?,?,?,?,?,?)',id,f.key,f.kind,f.stamp,f.bytes,f.cwd||null,f.root||null,'pending',null);
     store.exec('INSERT OR IGNORE INTO retired_operations SELECT id FROM claude_chat_ops WHERE session_id=?',id);
     for(const table of ['claude_chat_messages','claude_chat_runs','claude_chat_ops','claude_chat_meta','claude_chat_approvals','claude_chat_uploads','claude_chat_history','claude_chat_versions'])store.exec('DELETE FROM '+table+' WHERE session_id=?',id);
     store.exec('DELETE FROM events WHERE session_id=?',id);
     // Retire only the migrated metadata for this conversation. Never restart a terminal.
     if(this.legacy())store.exec("DELETE FROM claude_terminals WHERE id=? AND state='exited'",id);
     store.exec('DELETE FROM claude_chats WHERE id=?',id);
     store.exec('INSERT INTO deleted_claude_chats VALUES(?,?,?,?,?,?)',id,operationId,Date.now(),revision,plan.s.native_id,plan.shared.length+plan.outside.length);
 }
 async clean(){
  if(this.cleaning)return this.cleaning;
  const run=async()=>{
   const store=this.service.store;
   for(const row of store.all<CleanupRow>("SELECT * FROM claude_chat_cleanup WHERE state='pending' ORDER BY owner,key LIMIT 32")){
    try{
     if(!store.one('SELECT id FROM deleted_claude_chats WHERE id=?',row.owner))continue;
     let state='removed';
     if(row.kind==='upload'){
      if(this.sharedUpload(row.owner,row.key))state='preserved';
      else{const current=this.file(row.key);if(!current)state='missing';else{if(current.stamp!==row.stamp)throw Error('changed_after_confirmation');unlinkSync(row.key);try{rmdirSync(dirname(row.key));}catch{}}}
     }else{
      if(this.sharedNative(row.owner,row.key))state='preserved';
      else{
       if(row.root!==nativeRoot())throw Error('native_storage_changed');
       const info=await this.native.info(row.key,row.cwd!);
       if(info&&stamp(info)!==row.stamp)throw Error('changed_after_confirmation');
       try{await this.native.remove(row.key,row.cwd!);}catch(e:any){if(!info&&row.stamp==='null'&&!row.error&&/not found|does not exist|ENOENT/i.test(String(e?.message)))state='missing';else throw e;}
       if(await this.native.info(row.key,row.cwd!))throw Error('native_delete_unconfirmed');
      }
     }
     store.exec('UPDATE claude_chat_cleanup SET state=?,error=NULL WHERE owner=? AND key=?',state,row.owner,row.key);
    }catch(e:any){const reason=['changed_after_confirmation','native_storage_changed','native_delete_unconfirmed'].includes(e.message)?e.message:'cleanup_pending';store.exec('UPDATE claude_chat_cleanup SET error=? WHERE owner=? AND key=?',reason,row.owner,row.key);}
   }
  };
  this.cleaning=run();try{await this.cleaning;}finally{this.cleaning=null;}
 }
}
