import type {FastifyInstance} from 'fastify';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {z} from 'zod';
import {Manager,HttpError} from './manager.js';
import {hash,uid} from './store.js';
import {activeStates,type Session,type Attachment} from '../shared/types.js';
import type {DeletePreview,DeleteReceipt} from '../shared/session-actions.js';
import {ownedCandidate,enqueueOwnedFiles,cleanQueuedFiles,deletionStorage,type ManagedCandidate} from './managed-file-cleanup.js';
import {claudeFileReference} from './file-references.js';
import {maintainStorage} from './storage-maintenance.js';

function inheritedReferences(manager:Manager,id:string,files:Attachment[],excluding:ReadonlySet<string>=new Set([id])):{sessionId:string;file:Attachment}[]{
  if(!files.length)return [];
  const store=manager.store,result:{sessionId:string;file:Attachment}[]=[];
  for(const other of store.all<Session>('SELECT * FROM sessions WHERE id<>?',id)){
    if(excluding.has(other.id))continue;
    const missing=files.filter(f=>!store.one('SELECT id FROM uploads WHERE session_id=? AND path=?',other.id,f.path));
    if(!missing.length)continue;
    let raw='';try{raw=readFileSync(other.pi_path,'utf8');}catch(e:any){if(e.code!=='ENOENT')throw new HttpError(409,'无法核对其他分支的附件引用，原记录未删除');}
    const pending=store.all<{payload:string}>('SELECT p.payload FROM native_run_payloads p JOIN runs r ON r.id=p.run_id WHERE r.session_id=?',other.id).map(p=>p.payload).join('\n');
    for(const file of missing){const encoded=JSON.stringify(file.path).slice(1,-1);if(raw.includes(encoded)||raw.includes(file.path)||pending.includes(encoded))result.push({sessionId:other.id,file});}
  }
  return result;
}
export function filePlan(manager:Manager,id:string,excluding:ReadonlySet<string>=new Set([id])){
  const store=manager.store,s=store.session(id);if(!s)throw new HttpError(404,'会话不存在');
  const files=store.attachments(id),references=inheritedReferences(manager,id,files,excluding);
  const shared=new Set(store.all<{path:string;session_id:string}>('SELECT path,session_id FROM uploads WHERE session_id<>?',id).filter(f=>!excluding.has(f.session_id)).map(f=>resolve(f.path)));
  for(const r of references)shared.add(resolve(r.file.path));
  const nativeShared=store.all<{id:string;pi_path:string}>('SELECT id,pi_path FROM sessions WHERE id<>?',id).some(v=>!excluding.has(v.id)&&resolve(v.pi_path)===resolve(s.pi_path));
  const candidates:ManagedCandidate[]=[],sharedPaths:string[]=[],outsidePaths:string[]=[];
  const inputs=[{path:s.pi_path,kind:'native' as const},...files.map(f=>({path:f.path,kind:'upload' as const}))];
  const seen=new Set<string>();
  for(const f of inputs){const path=resolve(f.path);if(seen.has(path))continue;seen.add(path);
    if(f.kind==='native'?nativeShared:shared.has(path)||claudeFileReference(store,path,excluding)){sharedPaths.push(path);continue;}
    try{const c=ownedCandidate(manager.config,path,f.kind,id);if(c)candidates.push(c);}
    catch(e:any){if(['outside_managed_storage','unrecognized_upload_location','unrecognized_session_location','symlink_not_owned','managed_parent_changed','not_a_regular_file'].includes(e.message))outsidePaths.push(path);else throw new HttpError(409,'无法核对本地文件状态，暂未删除任何记录');}
  }
  return {candidates,references,sharedPaths,outsidePaths};
}
export function details(manager:Manager,id:string):DeletePreview {
  const s=manager.session(id),store=manager.store;
  const runs=store.all<{id:string;state:string;created_at:number}>('SELECT id,state,created_at FROM runs WHERE session_id=? ORDER BY created_at,id',id);
  const attachments=store.attachments(id),branches=store.all<{session_id:string}>('SELECT session_id FROM session_branches WHERE parent_id=? ORDER BY session_id',id);
  let nativeStamp:unknown=null;try{const f=statSync(s.pi_path);nativeStamp=[f.size,f.mtimeMs];}catch(e:any){if(e.code!=='ENOENT')throw new HttpError(409,'无法读取原生会话状态，暂未删除任何记录');}
  const active=runs.some(r=>activeStates.includes(r.state as any)),changing=manager.reconfiguring||manager.revising.size>0||manager.deleting.has(id);
  const plan=filePlan(manager,id);
  return {id,title:s.title,archived:!!s.archived,revision:hash(JSON.stringify(['disk-cleanup-v1',s,runs,attachments.map(f=>[f.id,f.path]),branches,nativeStamp,plan.candidates,plan.sharedPaths,plan.outsidePaths])),runCount:runs.length,attachmentCount:attachments.length,branchCount:branches.length,canDelete:!active&&!changing,reason:active?'请先结束或停止任务，再删除会话':changing?'会话正在更新，请稍后重试':undefined,storagePolicy:'remove-exclusive-managed-files',cleanupFiles:plan.candidates.length,cleanupBytes:plan.candidates.reduce((n,f)=>n+f.bytes,0),sharedFiles:plan.sharedPaths.length,outsideManagedFiles:plan.outsidePaths.length};
}
function receipt(manager:Manager,id:string,duplicate:boolean,preservedBranches:number):DeleteReceipt {
  const cleanup=deletionStorage(manager.store,id);
  return {id,deleted:true,duplicate,retainedNativeFiles:!cleanup.complete||cleanup.preservedFiles>0,preservedBranches,cleanup};
}
export function registerSessionDeletion(app:FastifyInstance,manager:Manager){
  app.get<{Params:{id:string}}>('/api/sessions/:id/delete-preview',req=>details(manager,req.params.id));
  app.delete<{Params:{id:string}}>('/api/sessions/:id',req=>{
    const b=z.object({operation_id:z.string().uuid(),confirmed:z.literal(true),expected_revision:z.string().length(64)}).strict().parse(req.body);
    return deleteSessionRecords(manager,req.params.id,b);
  });
  app.get<{Params:{id:string}}>('/api/deleted-sessions/:id/cleanup',req=>{
    const d=manager.store.one<any>('SELECT * FROM deleted_sessions WHERE id=?',req.params.id);if(!d)throw new HttpError(404,'删除记录不存在');return receipt(manager,d.id,true,d.preserved_branches);
  });
  // Retry exact committed manifests each minute. Bounded orphan maintenance
  // runs at startup and every six hours only while the host is idle.
  let nextSweep=0;
  const maintain=()=>{if(manager.closed||manager.revising.size||manager.deleting.size||manager.reconfiguring||manager.store.workspaceMutations.size)return;try{cleanQueuedFiles(manager.config,manager.store);if(Date.now()>=nextSweep){const result=maintainStorage(manager.config,manager.store);if(!result.deferred){nextSweep=Date.now()+6*3600000;if(result.removedFiles)console.log('Pi Anywhere storage cleanup',JSON.stringify({removedFiles:result.removedFiles,removedBytes:result.removedBytes}));}}}catch{console.warn('Pi Anywhere pending file cleanup will retry.');}};
  const timer=setInterval(maintain,60000),startup=setTimeout(maintain,15000);timer.unref();startup.unref();
  app.addHook('onClose',async()=>{clearInterval(timer);clearTimeout(startup);});
}
export async function deleteSessionRecords(manager:Manager,id:string,b:{operation_id:string;confirmed:true;expected_revision:string}):Promise<DeleteReceipt>{
  return manager.serial(id,async()=>{
    const store=manager.store,tombstone=store.one<{id:string;operation_id:string;preserved_branches:number}>('SELECT * FROM deleted_sessions WHERE id=? OR operation_id=?',id,b.operation_id);
    if(tombstone){if(tombstone.id!==id)throw new HttpError(409,'相同操作编号不能删除另一个会话');cleanQueuedFiles(manager.config,store,id);return receipt(manager,id,true,tombstone.preserved_branches);}
    if(store.one('SELECT operation_id FROM commands WHERE operation_id=?',b.operation_id)||store.one('SELECT operation_id FROM revision_operations WHERE operation_id=?',b.operation_id))throw new HttpError(409,'此操作编号已用于其他任务');
    store.assertWorkspaceMutable(manager.session(id).workspace_id);
    const preview=details(manager,id);if(!preview.canDelete)throw new HttpError(409,preview.reason!);
    if(preview.revision!==b.expected_revision)throw new HttpError(409,'会话已经变化，请重新确认后删除');
    manager.deleting.add(id);const runtime=manager.runtimes.get(id);
    try{
      if(runtime){await runtime.ready.catch(()=>{});manager.runtimes.delete(id);try{await runtime.rpc.close();if(runtime.rpc.alive)throw Error('still_alive');}catch{if(runtime.rpc.alive)manager.runtimes.set(id,runtime);throw new HttpError(409,'原生 Pi 退出尚未确认，未删除会话');}}
      // The manifest and session retirement are one durable transaction; only
      // afterwards can exact managed files be unlinked. No recursive deletion.
      const plan=filePlan(manager,id);manager.events.flush();
      store.transaction(()=>retirePiSession(manager,id,b.operation_id,preview.branchCount,plan));
      cleanQueuedFiles(manager.config,store,id);
      manager.events.publish(null,null,'session_deleted',{id},true);manager.events.publish(null,null,'sessions_changed',{},true);
      return receipt(manager,id,false,preview.branchCount);
    }finally{manager.deleting.delete(id);}
  });
}

/** Synchronous metadata retirement only; caller owns the SQLite transaction. */
export function retirePiSession(manager:Manager,id:string,operationId:string,preservedBranches:number,plan:ReturnType<typeof filePlan>){
 const store=manager.store;
        for(const {sessionId,file} of plan.references)store.exec('INSERT INTO uploads VALUES(?,?,?,?,?,?,?)',uid(),sessionId,file.name,file.path,file.mime,file.size,file.created_at);
        enqueueOwnedFiles(store,id,plan.candidates,plan.sharedPaths.length+plan.outsidePaths.length);
        store.exec('INSERT OR IGNORE INTO retired_operations SELECT operation_id FROM commands WHERE session_id=?',id);
        store.exec('INSERT OR IGNORE INTO retired_operations SELECT operation_id FROM revision_operations WHERE session_id=? OR child_id=?',id,id);
        store.exec('INSERT OR IGNORE INTO retired_operations SELECT operation_id FROM version_switch_operations WHERE session_id=?',id);
        store.exec('DELETE FROM version_switch_operations WHERE session_id=?',id);
        store.exec('DELETE FROM native_run_payloads WHERE run_id IN (SELECT id FROM runs WHERE session_id=?)',id);
        store.exec('DELETE FROM revision_operations WHERE session_id=? OR child_id=?',id,id);
        store.exec('DELETE FROM session_model_preferences WHERE session_id=?',id);
        store.exec('DELETE FROM session_branches WHERE session_id=? OR parent_id=?',id,id);
        store.exec('DELETE FROM commands WHERE session_id=?',id);
        store.exec('DELETE FROM events WHERE session_id=?',id);
        store.exec('DELETE FROM runs WHERE session_id=?',id);
        store.exec('DELETE FROM uploads WHERE session_id=?',id);
        store.exec('DELETE FROM sessions WHERE id=?',id);
        store.exec('INSERT INTO deleted_sessions VALUES(?,?,?,?)',id,operationId,Date.now(),preservedBranches);
}
