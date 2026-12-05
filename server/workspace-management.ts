import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {hash,uid} from './store.js';
import {HttpError,type Manager} from './manager.js';
import type {ClaudeChats} from './claude-chat.js';
import type {AgyChats} from './agy-chat.js';
import type {Session,Workspace} from '../shared/types.js';
import type {ChatSession} from '../shared/claude-chat.js';
import type {WorkspaceDeletePreview,WorkspaceDeleteReceipt} from '../shared/workspace-actions.js';
import {details,filePlan,retirePiSession} from './session-deletion.js';
import {cleanQueuedFiles,deletionStorage} from './managed-file-cleanup.js';

type DeleteBody={operation_id:string;confirmed:true;expected_revision:string;delete_sessions:boolean};
/** One shared catalogue operation for both engines. Files are removed only by
 * the existing exact-file cleanup queues AFTER an all-or-none SQLite commit.
 * A project directory is an informational path, never a deletion target. */
export class WorkspaceManagement {
 constructor(public pi:Manager,public claude:ClaudeChats,public agy?:AgyChats){}
 private agyAdmission<T>(fn:()=>Promise<T>):Promise<T>{return this.agy?this.agy.serial('send-admission',fn):fn();}
 private get store(){return this.pi.store;}
 private workspace(id:string){const w=this.store.workspace(id);if(!w)throw new HttpError(this.store.one('SELECT id FROM deleted_workspaces WHERE id=?',id)?410:404,'工作区不存在或已移除');return w;}
 private members(id:string){return {pi:this.store.all<Session>('SELECT * FROM sessions WHERE workspace_id=? ORDER BY id',id),claude:this.store.all<ChatSession>('SELECT * FROM claude_chats WHERE workspace_id=? ORDER BY id',id),agy:this.agy?.list().filter(s=>s.workspace_id===id).sort((a,b)=>a.id.localeCompare(b.id))||[]};}
 private legacy(id:string){return this.store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='claude_terminals'")?this.store.all<any>('SELECT * FROM claude_terminals WHERE workspace_id=? ORDER BY id',id):[];}
 async inspect(id:string,internal=false){
  const w=this.workspace(id),members=this.members(id),legacy=this.legacy(id),excluding=new Set([...members.pi,...members.claude].map(s=>s.id));
  const pis=members.pi.map(s=>({s,preview:details(this.pi,s.id),plan:filePlan(this.pi,s.id,excluding)}));
  const chats=[];
  for(const s of members.claude)chats.push({s,preview:await this.claude.deletion.preview(s.id),plan:await this.claude.deletion.plan(s.id,excluding)});
  const agys=members.agy.map(s=>({s,preview:this.agy!.preview(s.id)}));
  const previews=[...pis,...chats,...agys].map(p=>p.preview);
  const unrepresented=legacy.filter(l=>!members.claude.some(s=>s.id===l.id));
  const reason=!internal&&this.store.workspaceMutations.has(id)?'工作区正在删除，请稍后':this.pi.reconfiguring?'模型配置正在更新，请稍后':legacy.some(l=>l.state!=='exited')?'旧版执行器尚未退出，请先结束任务':unrepresented.length?'存在尚未导入的旧版 Claude 会话，请先处理旧历史':previews.find(p=>!p.canDelete)?.reason;
  const files=new Map<string,number>(),preserved=new Set<string>();
  for(const p of pis){for(const f of p.plan.candidates)files.set('pi:'+f.path,f.bytes);for(const f of [...p.plan.sharedPaths,...p.plan.outsidePaths])preserved.add(f);}
  for(const p of chats){for(const f of p.plan.candidates)files.set('claude:'+f.kind+':'+f.key,f.bytes);for(const f of [...p.plan.shared,...p.plan.outside])preserved.add(f);}
  const preview:WorkspaceDeletePreview={id,name:w.name,path:w.path,revision:hash(JSON.stringify([w,pis.map(p=>[p.s,p.preview.revision,p.plan]),chats.map(p=>[p.s,p.preview.revision,p.plan]),agys.map(p=>[p.s,p.preview.revision]),legacy])),pi:{total:members.pi.length,archived:members.pi.filter(s=>!!s.archived).length},claude:{total:members.claude.length,archived:members.claude.filter(s=>!!s.archived).length},agy:{total:members.agy.length,archived:members.agy.filter(s=>!!s.archived).length},legacy:unrepresented.length,totalSessions:members.pi.length+members.claude.length+members.agy.length,runCount:previews.reduce((n,p)=>n+p.runCount,0),attachmentCount:previews.reduce((n,p)=>n+p.attachmentCount,0),canDelete:!reason,reason,cleanupFiles:files.size,cleanupBytes:[...files.values()].reduce((a,b)=>a+b,0),preservedFiles:preserved.size+agys.filter(p=>!!p.s.native_id).length,projectFilesPreserved:true};
  return {preview,w,pis,chats,agys,legacy};
 }
 async preview(id:string){return (await this.inspect(id)).preview;}
 rename(id:string,b:{name:string;expected_name:string}):Workspace{
  this.store.assertWorkspaceMutable(id);const w=this.workspace(id);
  if(w.name!==b.expected_name&&w.name!==b.name)throw new HttpError(409,'工作区名称已被其他设备修改，请刷新后重试');
  this.store.exec('UPDATE workspaces SET name=? WHERE id=?',b.name,id);
  // Refresh current snapshot labels too; execution path/identity never changes.
  for(const [sid,r] of this.claude.runtimes)if(r.view.session.workspace_id===id)r.view.workspace={...r.view.workspace,name:b.name};
  for(const r of this.agy?.runtimes.values()||[])if(r.view.session.workspace_id===id)r.view.workspace={...r.view.workspace,name:b.name};
  const result=this.workspace(id);this.pi.events.publish(null,null,'workspaces_changed',{id,name:b.name},true);return result;
 }
 receipt(id:string,duplicate=true):WorkspaceDeleteReceipt{
  const row=this.store.one<{receipt:string}>('SELECT receipt FROM deleted_workspaces WHERE id=?',id);if(!row)throw new HttpError(404,'工作区删除记录不存在');
  const result=JSON.parse(row.receipt) as WorkspaceDeleteReceipt;
  const receipts=[...result.piSessionIds.map(s=>deletionStorage(this.store,s)),...result.claudeSessionIds.map(s=>this.claude.deletion.receipt(s).cleanup!),...(result.agySessionIds||[]).map(s=>this.agy!.receipt(s).cleanup)];
  result.cleanup={complete:receipts.every(c=>c.complete),pendingFiles:0,removedFiles:0,removedBytes:0,preservedFiles:0,missingFiles:0};
  for(const c of receipts)for(const key of ['pendingFiles','removedFiles','removedBytes','preservedFiles','missingFiles'] as const)result.cleanup[key]+=c[key];
  return {...result,duplicate};
 }
 async remove(id:string,b:DeleteBody):Promise<WorkspaceDeleteReceipt>{
  const digest=hash(JSON.stringify(b));
  return this.pi.serial('workspace:'+id,()=>this.claude.serial('send-admission',()=>this.agyAdmission(async()=>{
   const old=this.store.one<any>('SELECT * FROM deleted_workspaces WHERE id=? OR operation_id=?',id,b.operation_id);
   if(old){if(old.id!==id||old.operation_id===b.operation_id&&old.digest!==digest)throw new HttpError(409,'此操作编号已用于不同的删除请求');return this.receipt(id);}
   for(const [table,column] of [['commands','operation_id'],['revision_operations','operation_id'],['version_switch_operations','operation_id'],['claude_chat_ops','id'],['retired_operations','operation_id'],['deleted_sessions','operation_id'],['deleted_claude_chats','operation_id']])if(this.store.one(`SELECT ${column} FROM ${table} WHERE ${column}=?`,b.operation_id))throw new HttpError(409,'此操作编号已用于其他操作');
   if(this.agy&&this.store.one('SELECT id FROM agy_chat_ops WHERE id=?',b.operation_id))throw new HttpError(409,'此操作编号已用于 Antigravity 操作');
   this.store.assertWorkspaceMutable(id);this.store.workspaceMutations.add(id);
   const initial=this.members(id),locks:Array<(next:()=>Promise<WorkspaceDeleteReceipt>)=>Promise<WorkspaceDeleteReceipt>>=[...initial.pi.map(s=>(next:()=>Promise<WorkspaceDeleteReceipt>)=>this.pi.serial(s.id,next)),...initial.claude.map(s=>(next:()=>Promise<WorkspaceDeleteReceipt>)=>this.claude.serial(s.id,next)),...initial.agy.map(s=>(next:()=>Promise<WorkspaceDeleteReceipt>)=>this.agy!.serial(s.id,next))];
   const locked=async(n:number):Promise<WorkspaceDeleteReceipt>=>n<locks.length?locks[n](async()=>locked(n+1)):perform();
   const perform=async()=>{
    // Settle pre-existing idle worker initialization before creating the preview.
    for(const s of initial.pi)await this.pi.runtimes.get(s.id)?.ready.catch(()=>{});
    for(const s of initial.claude)await this.claude.runtimes.get(s.id)?.ready.catch(()=>{});
    for(const s of initial.agy)await this.agy!.runtimes.get(s.id)?.ready.catch(()=>{});
    const first=await this.inspect(id,true),p=first.preview;
    if(!p.canDelete)throw new HttpError(409,p.reason!);
    if(p.revision!==b.expected_revision)throw new HttpError(409,'工作区或会话已变化，请重新核对后删除');
    if(p.totalSessions&&!b.delete_sessions)throw new HttpError(409,'请明确确认同时删除此工作区内所有引擎的会话历史');
    for(const entry of first.pis){const r=this.pi.runtimes.get(entry.s.id);if(!r)continue;this.pi.runtimes.delete(entry.s.id);try{await r.rpc.close();if(r.rpc.alive)throw Error('still_alive');}catch{if(r.rpc.alive)this.pi.runtimes.set(entry.s.id,r);throw new HttpError(409,'Pi 执行器退出尚未确认，未删除任何会话或工作区');}}
    for(const entry of first.chats){const r=this.claude.runtimes.get(entry.s.id);if(!r)continue;try{await this.claude.release(entry.s.id,r);if(r.driver.alive)throw Error('still_alive');}catch{if(r.driver.alive)this.claude.runtimes.set(entry.s.id,r);throw new HttpError(409,'Claude 执行器退出尚未确认，未删除任何会话或工作区');}}
    for(const entry of first.agys)await this.agy!.release(entry.s.id);
    const current=await this.inspect(id,true);
    if(current.preview.revision!==p.revision)throw new HttpError(409,'关闭执行器期间历史有更新，请重新核对；尚未删除记录');
    if(!current.preview.canDelete)throw new HttpError(409,current.preview.reason!);
    const result:WorkspaceDeleteReceipt={id,deleted:true,duplicate:false,piSessionIds:current.pis.map(p=>p.s.id),claudeSessionIds:current.chats.map(p=>p.s.id),agySessionIds:current.agys.map(p=>p.s.id),projectFilesPreserved:true,cleanup:{complete:false,pendingFiles:0,removedFiles:0,removedBytes:0,preservedFiles:0,missingFiles:0}};
    const owned=new Set(result.piSessionIds),seenPi=new Set<string>(),seenClaude=new Set<string>();
    this.pi.events.flush();
    this.store.transaction(()=>{
     for(const entry of current.pis){const plan={...entry.plan,candidates:entry.plan.candidates.filter(f=>{if(seenPi.has(f.path))return false;seenPi.add(f.path);return true;})};const preservedBranches=this.store.all<{session_id:string}>('SELECT session_id FROM session_branches WHERE parent_id=?',entry.s.id).filter(r=>!owned.has(r.session_id)).length;retirePiSession(this.pi,entry.s.id,uid(),preservedBranches,plan);}
     for(const entry of current.chats){const plan={...entry.plan,candidates:entry.plan.candidates.filter(f=>{const key=f.kind+':'+f.key;if(seenClaude.has(key))return false;seenClaude.add(key);return true;})};this.claude.deletion.retire(entry.s.id,uid(),entry.preview.revision,plan);}
     for(const entry of current.agys)this.agy!.retire(entry.s.id,uid(),entry.preview.revision);
     if(current.legacy.length)this.store.exec('DELETE FROM claude_terminals WHERE workspace_id=?',id);
     this.store.exec('DELETE FROM workspaces WHERE id=?',id);
     this.store.exec('INSERT INTO deleted_workspaces VALUES(?,?,?,?,?)',id,b.operation_id,digest,Date.now(),JSON.stringify(result));
    });
    this.pi.events.publish(null,null,'workspace_deleted',{id,piSessionIds:result.piSessionIds,claudeSessionIds:result.claudeSessionIds,agySessionIds:result.agySessionIds},true);
    this.pi.events.publish(null,null,'workspaces_changed',{},true);this.pi.events.publish(null,null,'sessions_changed',{},true);this.pi.events.publish(null,null,'claude_sessions_changed',{},true);this.pi.events.publish(null,null,'agy_sessions_changed',{},true);
    // Metadata deletion is complete even when a later file cleanup must retry.
    try{cleanQueuedFiles(this.pi.config,this.store);await this.claude.deletion.clean();}catch{}
    return this.receipt(id,false);
   };
   try{return await locked(0);}finally{this.store.workspaceMutations.delete(id);}
  })));
 }
}
export function registerWorkspaceManagement(app:FastifyInstance,pi:Manager,claude:ClaudeChats,agy?:AgyChats){
 const service=new WorkspaceManagement(pi,claude,agy),uuid=z.string().uuid();
 app.get<{Params:{id:string}}>('/api/workspaces/:id/delete-preview',req=>service.preview(uuid.parse(req.params.id)));
 app.patch<{Params:{id:string}}>('/api/workspaces/:id',req=>service.rename(uuid.parse(req.params.id),z.object({name:z.string().trim().min(1).max(80),expected_name:z.string().max(80)}).strict().parse(req.body)));
 app.delete<{Params:{id:string}}>('/api/workspaces/:id',req=>service.remove(uuid.parse(req.params.id),z.object({operation_id:uuid,confirmed:z.literal(true),expected_revision:z.string().length(64),delete_sessions:z.boolean().default(false)}).strict().parse(req.body)));
 app.get<{Params:{id:string}}>('/api/deleted-workspaces/:id',req=>service.receipt(uuid.parse(req.params.id)));
 return service;
}
