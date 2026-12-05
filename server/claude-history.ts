import {forkSession,getSessionMessages,getSessionInfo,type SessionMessage} from '@anthropic-ai/claude-agent-sdk';
import {randomUUID} from 'node:crypto';
import {validTime} from '../shared/claude-message-time.js';
import {HttpError,pathsOverlap} from './manager.js';
import type {ClaudeChats} from './claude-chat.js';
import {hash} from './store.js';
import {nativeBlock} from './claude-chat-events.js';
import {emptyClaudeMetadata,type ChatMessage,type ChatRun} from '../shared/claude-chat.js';
import type {ClaudeHistoryPoint,ClaudeHistoryVersion,ClaudeRewindMode,ClaudeRewindPreview,ClaudeRewindReceipt} from '../shared/claude-history.js';
export interface NativeHistory {
 messages(id:string,cwd:string):Promise<SessionMessage[]>;
 info(id:string,cwd:string):Promise<{lastModified:number;fileSize?:number}|undefined>;
 fork(id:string,cwd:string,upTo:string):Promise<{sessionId:string}>;
}
const nativeHistoryApi:NativeHistory={messages:(id,dir)=>getSessionMessages(id,{dir}),info:(id,dir)=>getSessionInfo(id,{dir}),fork:(id,dir,upToMessageId)=>forkSession(id,{dir,upToMessageId})};
const rawText=(record:SessionMessage)=>{const m=record.message as any,c=m?.content;return typeof c==='string'?c:Array.isArray(c)?c.filter(b=>b.type==='text').map(b=>b.text||'').join('\n'):'';};
const isPrompt=(m:SessionMessage)=>m.type==='user'&&!m.parent_tool_use_id&&!!rawText(m)&&!(m.message as any)?.content?.some?.((b:any)=>b.type==='tool_result');
interface SavedView {messages:ChatMessage[];meta:{data:string;tasks:string}|null;runId:string|null;}
/** Product history versions reference native SDK forks; they are NOT extra
 * sidebar conversations, custom agents, transcript edits, or file rollbacks. */
export class ClaudeHistory {
 busy=new Set<string>();
 constructor(public service:ClaudeChats,public native:NativeHistory=nativeHistoryApi){
  service.store.db.exec(`CREATE TABLE IF NOT EXISTS claude_chat_history(session_id TEXT PRIMARY KEY,version_id TEXT NOT NULL,run_id TEXT);
   CREATE TABLE IF NOT EXISTS claude_chat_versions(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,native_id TEXT,title TEXT NOT NULL,created_at INTEGER NOT NULL,data TEXT NOT NULL);`);
 }
 private idle(id:string){const s=this.service.assertAvailable(id);if(this.service.active(id)||this.service.background(id))throw new HttpError(409,'请先结束前台任务、待确认事项和后台任务，再操作历史');if(s.archived)throw new HttpError(409,'请先恢复归档会话');return s;}
 currentRun(id:string):ChatRun|null{const head=this.service.store.one<{run_id:string|null}>('SELECT run_id FROM claude_chat_history WHERE session_id=?',id);return head?head.run_id?this.service.run(head.run_id):null:this.service.store.one<ChatRun>('SELECT * FROM claude_chat_runs WHERE session_id=? ORDER BY started_at DESC LIMIT 1',id)||null;}
 versions(id:string):ClaudeHistoryVersion[]{this.service.row(id);const head=this.service.store.one<{version_id:string}>('SELECT version_id FROM claude_chat_history WHERE session_id=?',id);return this.service.store.all<any>('SELECT id,title,created_at FROM claude_chat_versions WHERE session_id=? ORDER BY created_at,rowid',id).map(v=>({id:v.id,title:v.title,createdAt:v.created_at,current:v.id===head?.version_id}));}
 private view(id:string):SavedView{const r=this.service.runtimes.get(id);if(r)this.service.flush(id,r);return {messages:this.service.store.all<{data:string}>('SELECT data FROM claude_chat_messages WHERE session_id=? ORDER BY at,rowid',id).map(v=>JSON.parse(v.data)),meta:this.service.store.one<{data:string;tasks:string}>('SELECT data,tasks FROM claude_chat_meta WHERE session_id=?',id)||null,runId:this.currentRun(id)?.id||null};}
 private saveCurrent(id:string){
  const store=this.service.store,s=this.service.row(id),data=this.view(id),head=store.one<{version_id:string}>('SELECT version_id FROM claude_chat_history WHERE session_id=?',id);
  if(head)store.exec('UPDATE claude_chat_versions SET native_id=?,data=? WHERE id=?',s.native_id,JSON.stringify(data),head.version_id);
  else{const v=randomUUID();store.exec('INSERT INTO claude_chat_versions VALUES(?,?,?,?,?,?)',v,id,s.native_id,'原始版本',Date.now(),JSON.stringify(data));store.exec('INSERT INTO claude_chat_history VALUES(?,?,?)',id,v,data.runId);}
 }
 private async stopIdle(id:string){const r=this.service.runtimes.get(id);if(!r)return;await r.ready.catch(()=>{});try{await this.service.release(id,r);}catch{if(r.driver.alive)this.service.runtimes.set(id,r);throw new HttpError(409,'原生执行器退出未确认，历史没有切换');}if(r.driver.alive){this.service.runtimes.set(id,r);throw new HttpError(409,'原生执行器尚未退出，历史没有切换');}}
 private async transcript(id:string){const s=this.service.row(id),cwd=this.service.store.workspace(s.workspace_id)!.path;if(!s.native_id)return {s,cwd,messages:[] as SessionMessage[],info:undefined};const messages=await this.native.messages(s.native_id,cwd),info=await this.native.info(s.native_id,cwd);return {s,cwd,messages,info};}
 private point(raw:SessionMessage,view:SavedView):ClaudeHistoryPoint{const user=view.messages.find(m=>m.role==='user'&&(m.nativeId===raw.uuid||m.id===raw.uuid));return {id:raw.uuid,messageId:user?.id,text:user?user.blocks.filter(b=>b.type==='text').map(b=>b.text||'').join('\n'):rawText(raw),at:user?.timestampKnown===false?validTime((raw as any).timestamp):user?.at||validTime((raw as any).timestamp)};}
 async points(id:string){const t=await this.transcript(id),view=this.view(id);return {points:t.messages.filter(isPrompt).map(m=>this.point(m,view)),versions:this.versions(id),canChange:!this.service.active(id)&&!this.service.background(id)&&!t.s.archived,checkpointNote:'文件恢复仅覆盖原生 Write/Edit/NotebookEdit 已记录的检查点；旧会话可能没有文件快照。'};}
 async preview(id:string,target:string,mode:ClaudeRewindMode):Promise<ClaudeRewindPreview>{
  this.idle(id);const t=await this.transcript(id),index=t.messages.findIndex(m=>m.uuid===target&&isPrompt(m));if(index<0)throw new HttpError(409,'原生历史中没有这个用户消息，未猜测回退位置');
  const point=this.point(t.messages[index],this.view(id));let files:ClaudeRewindPreview['files'];
  if(mode!=='conversation'){
   this.service.assertWorkspace(id);const r=await this.service.ensure(id);
   files=r.driver.rewindFiles?await r.driver.rewindFiles(target,true):{canRewind:false,error:'当前原生执行器没有文件回退接口'};
  }
  const info=t.s.native_id?await this.native.info(t.s.native_id,t.cwd):undefined;
  const current=this.idle(id);if(current.native_id!==t.s.native_id)throw new HttpError(409,'原生历史已切换，请重新选择回退点');
  const reason=mode!=='conversation'&&!files?.canRewind?files?.error||'这个时间点没有可用的原生文件检查点':undefined;
  return {point,mode,canRewind:!reason,reason,files,messagesAfter:t.messages.length-index,revision:hash(JSON.stringify([current.revision,current.updated_at,this.currentRun(id),t.s.native_id,info?.lastModified,info?.fileSize,target,mode,files]))};
 }
 private replace(id:string,versionId:string,nativeId:string|null,view:SavedView){
  const store=this.service.store;
  store.exec('DELETE FROM claude_chat_messages WHERE session_id=?',id);
  for(const m of view.messages)store.exec('INSERT INTO claude_chat_messages VALUES(?,?,?,?,?)',m.id,id,m.runId,m.at,JSON.stringify(m));
  store.exec('DELETE FROM claude_chat_meta WHERE session_id=?',id);
  if(view.meta)store.exec('INSERT INTO claude_chat_meta VALUES(?,?,?)',id,view.meta.data,view.meta.tasks);
  store.exec('UPDATE claude_chats SET native_id=?,revision=revision+1,updated_at=? WHERE id=?',nativeId,Date.now(),id);
  store.exec('UPDATE claude_chat_history SET version_id=?,run_id=? WHERE session_id=?',versionId,view.runId,id);
 }
 private mappedView(id:string,kept:SessionMessage[],forked:SessionMessage[],target:string):SavedView{
  const old=this.view(id),targetUI=old.messages.findIndex(m=>m.role==='user'&&(m.nativeId===target||m.id===target));
  const mapping=new Map(kept.map((m,i)=>[m.uuid,forked[i]?.uuid]));
  if(kept.length!==forked.length||kept.some((m,i)=>m.type!==forked[i].type||JSON.stringify(m.message)!==JSON.stringify(forked[i].message)))throw new HttpError(409,'原生复制后的消息链未通过核对，未切换当前历史');
  let messages:ChatMessage[];
  if(targetUI>=0)messages=old.messages.slice(0,targetUI).map(m=>{const nativeId=mapping.get(m.nativeId||m.id);return {...m,...(nativeId?{nativeId}:{}),live:false};});
  else{
   // Imported old UI records may predate UUID mapping. Render SDK records;
   // do not guess a matching turn by similar text or fabricate timestamps.
   messages=[];for(let i=0;i<forked.length;i++){const m=forked[i],c=(m.message as any)?.content;const blocks=(typeof c==='string'?[{type:'text',text:c}]:c||[]).map(nativeBlock).filter(Boolean);if((m.type==='user'||m.type==='assistant')&&blocks.length)messages.push({id:'history:'+m.session_id+':'+m.uuid,nativeId:m.uuid,runId:'',role:m.type,at:validTime((m as any).timestamp)||i,blocks,live:false,timestampKnown:!!validTime((m as any).timestamp),parent:m.parent_tool_use_id});}
  }
  const lastRun=messages.length?messages[messages.length-1].runId:null;
  return {messages,runId:lastRun&&this.service.store.one('SELECT id FROM claude_chat_runs WHERE id=?',lastRun)?lastRun:null,meta:{data:JSON.stringify(emptyClaudeMetadata()),tasks:'[]'}};
 }
 async rewind(id:string,b:{operation_id:string;target:string;mode:ClaudeRewindMode;expected_revision:string}):Promise<ClaudeRewindReceipt>{
  const service=this.service;return service.serial('send-admission',()=>service.serial(id,async()=>{
   service.row(id);const replay=service.duplicate(b.operation_id,id,'rewind',b);if(replay)return {...replay,replayed:true};this.idle(id);
   // Share Pi's existing project execution lease while file restore is in
   // progress. Merely checking for a running task before awaiting is a race.
   const fileLease='claude-rewind-'+b.operation_id;
   if(b.mode!=='conversation'){
    service.assertWorkspace(id);const path=service.store.workspace(service.row(id).workspace_id)!.path;
    if(service.pi.reconfiguring||[...service.pi.locks.values()].some(p=>pathsOverlap(path,p)))throw new HttpError(409,'工作区正在执行或切换历史，请稍后再恢复文件');
    service.pi.locks.set(fileLease,path);
   }
   try{
    const preview=await this.preview(id,b.target,b.mode);if(!preview.canRewind)throw new HttpError(409,preview.reason!);if(preview.revision!==b.expected_revision)throw new HttpError(409,'会话或文件检查点已变化，请重新预览');
    const t=await this.transcript(id),index=t.messages.findIndex(m=>m.uuid===b.target);if(index<0)throw new HttpError(409,'回退点不再存在');
    const runtime=service.runtimes.get(id);this.busy.add(id);service.reserve(b.operation_id,id,'rewind',b);
    const receipt:ClaudeRewindReceipt={id,operationId:b.operation_id,mode:b.mode,taskSubmitted:false};
    try{
     if(b.mode!=='conversation'){
      if(!runtime?.driver.rewindFiles)throw new HttpError(409,'文件恢复接口不可用');
      receipt.files=await runtime.driver.rewindFiles(b.target,false);
      if(!receipt.files.canRewind)throw new HttpError(409,receipt.files.error||'原生文件恢复未确认');
     }
     if(b.mode!=='files'){
      await this.stopIdle(id);this.saveCurrent(id);
      const kept=t.messages.slice(0,index);let nativeId:string|null=null,records:SessionMessage[]=[];
      if(kept.length){const result=await this.native.fork(t.s.native_id!,t.cwd,kept[kept.length-1].uuid);nativeId=result.sessionId;service.store.exec('UPDATE claude_chat_ops SET result=? WHERE id=?',JSON.stringify({...receipt,nativeForkId:nativeId}),b.operation_id);records=await this.native.messages(nativeId,t.cwd);}
      const view=this.mappedView(id,kept,records,b.target),versionId=randomUUID();
      service.store.transaction(()=>{service.store.exec('INSERT INTO claude_chat_versions VALUES(?,?,?,?,?,?)',versionId,id,nativeId,'回退：'+preview.point.text.slice(0,36),Date.now(),JSON.stringify(view));this.replace(id,versionId,nativeId,view);service.done(b.operation_id,{...receipt,versionId,draft:preview.point.text});});
      receipt.versionId=versionId;receipt.draft=preview.point.text;
     }else{service.store.exec('UPDATE claude_chats SET revision=revision+1,updated_at=? WHERE id=?',Date.now(),id);service.done(b.operation_id,receipt);}
     service.events.publish(null,null,'claude_sessions_changed',{id,historyChanged:b.mode!=='files'},true);return receipt;
    }catch(e){const saved=service.store.one<{result:string|null}>('SELECT result FROM claude_chat_ops WHERE id=?',b.operation_id);service.store.exec("UPDATE claude_chat_ops SET state='uncertain',result=? WHERE id=?",JSON.stringify({...receipt,...(saved?.result?JSON.parse(saved.result):{})}),b.operation_id);throw e;}finally{this.busy.delete(id);}
   }finally{if(b.mode!=='conversation'){service.pi.locks.delete(fileLease);service.pi.pump();}}
  }));
 }
 async switchVersion(id:string,b:{operation_id:string;version_id:string;revision:number}){const service=this.service;return service.serial('send-admission',()=>service.serial(id,async()=>{
  service.row(id);const replay=service.duplicate(b.operation_id,id,'history-switch',b);if(replay)return {...replay,replayed:true};const s=this.idle(id);if(s.revision!==b.revision)throw new HttpError(409,'会话已变化，请刷新历史版本');
  const target=service.store.one<any>('SELECT * FROM claude_chat_versions WHERE id=? AND session_id=?',b.version_id,id);if(!target)throw new HttpError(404,'历史版本不存在');
  const head=service.store.one<{version_id:string}>('SELECT version_id FROM claude_chat_history WHERE session_id=?',id);if(head?.version_id===target.id){service.reserve(b.operation_id,id,'history-switch',b);return service.done(b.operation_id,{id,versionId:target.id,taskSubmitted:false});}
  const view=JSON.parse(target.data) as SavedView;this.busy.add(id);try{await this.stopIdle(id);service.store.transaction(()=>{service.reserve(b.operation_id,id,'history-switch',b);this.saveCurrent(id);this.replace(id,target.id,target.native_id,view);service.done(b.operation_id,{id,versionId:target.id,taskSubmitted:false});});service.events.publish(null,null,'claude_sessions_changed',{id,historyChanged:true},true);return {id,versionId:target.id,taskSubmitted:false};}finally{this.busy.delete(id);}
 }));}
}
