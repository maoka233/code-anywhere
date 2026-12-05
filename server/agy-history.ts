import {messageAgyAttachments} from '../shared/agy-attachments.js';
import {randomUUID} from 'node:crypto';
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));import {homedir} from 'node:os';
import {HttpError,pathsOverlap} from './manager.js';import {hash} from './store.js';import type {AgyChats} from './agy-chat.js';
import type {ChatMessage} from '../shared/claude-chat.js';import type {AgyRun} from '../shared/agy.js';
import type {AgyHistoryPoint,AgyHistoryVersion,AgyRewindPreview,AgyRewindReceipt,AgyHistoryView} from '../shared/agy-history.js';
import {NativeAgyHistoryClient,nativeAgyText,nativeAgyStepPayload,type NativeAgyHistoryFactory,type NativeAgyTrajectory,type NativeAgyHistoryConnection} from './agy-native-history.js';
import {alignAgyInputs} from './agy-continuity.js';
export interface SavedView {messages:ChatMessage[];meta:{data:string;tasks:string}|null;approvals:any[];runId:string|null;accountId:string|null;}
const displayText=(m:ChatMessage)=>m.blocks.filter(b=>b.type==='text').map(b=>b.text||'').join('\n');
const userText=(m:ChatMessage)=>m.role==='user'&&typeof m.nativeInput==='string'?m.nativeInput:displayText(m);
/** Each app version references a real native conversation. Rewind clones the
 * complete native thread first, then invokes conversation-only revert on that
 * NEW clone. No native DB edits, historical tool replay, or filesystem restore. */
export class AgyHistory {
 readonly busy=new Set<string>();private closed=false;private clients=new Set<NativeAgyHistoryConnection>();
 constructor(readonly service:AgyChats,public native:NativeAgyHistoryFactory=c=>NativeAgyHistoryClient.open(c)){
  service.store.db.exec(`CREATE TABLE IF NOT EXISTS agy_chat_history(session_id TEXT PRIMARY KEY,version_id TEXT NOT NULL,run_id TEXT);
   CREATE TABLE IF NOT EXISTS agy_chat_versions(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,native_id TEXT,account_id TEXT,title TEXT NOT NULL,created_at INTEGER NOT NULL,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS agy_native_lineage(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,from_native TEXT,to_native TEXT NOT NULL,from_account TEXT,to_account TEXT,created_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS agy_lineage_session ON agy_native_lineage(session_id);`);
 }
 currentRun(id:string):AgyRun|null {const st=this.service.store,head=st.one<{run_id:string|null}>('SELECT run_id FROM agy_chat_history WHERE session_id=?',id);return head?(head.run_id?this.service.run(head.run_id)||null:null):st.one<AgyRun>('SELECT * FROM agy_chat_runs WHERE session_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1',id)||null;}
 /** Account routing is invisible. Legacy route versions (created before seamless
  * routing) are continuations of the same logical conversation: a version whose
  * complete message sequence is contained in a later route/current version is
  * superseded and not offered as a separate branch. Rows are never deleted. */
 versions(id:string):AgyHistoryVersion[]{this.service.row(id);const st=this.service.store,head=st.one<{version_id:string}>('SELECT version_id FROM agy_chat_history WHERE session_id=?',id)?.version_id;
  const rows=st.all<any>('SELECT * FROM agy_chat_versions WHERE session_id=? ORDER BY created_at,rowid',id),route=(v:any)=>String(v.title).startsWith('账号切换');
  const live=st.all<{id:string}>('SELECT id FROM agy_chat_messages WHERE session_id=? ORDER BY rowid',id).map(r=>r.id);
  const lists=new Map<string,string[]>(rows.map(v=>[v.id,v.id===head?live:(JSON.parse(v.data).messages as ChatMessage[]).map(m=>m.id)]));
  const within=(a:string[],b:string[])=>a.length<=b.length&&a.every((x,i)=>x===b[i]);
  const visible=rows.some(route)?rows.filter(v=>v.id===head||String(v.title).startsWith('回退：')||!rows.some(o=>o!==v&&(route(o)||o.id===head)&&(o.created_at>v.created_at||o.created_at===v.created_at&&rows.indexOf(o)>rows.indexOf(v))&&within(lists.get(v.id)!,lists.get(o.id)!))):rows;
  return visible.map(v=>({id:v.id,title:route(v)?'对话分支':v.title,createdAt:v.created_at,current:v.id===head,messageCount:lists.get(v.id)!.length}));}
 private idle(id:string){this.service.nativeUndo?.assertMutable(id);const s=this.service.row(id),r=this.service.runtimes.get(id);this.service.store.assertWorkspaceMutable(s.workspace_id);if(this.closed||this.service.closed)throw new HttpError(503,'服务正在关闭');if(s.archived)throw new HttpError(409,'请先恢复归档会话');if(this.service.active(id)||r?.uncertain||r&&this.service.background(r)||[...this.service.pending.values()].some(p=>p.approval.session_id===id))throw new HttpError(409,'请先结束任务、待确认操作和后台执行，再回退历史');const tasks=this.service.store.one<{tasks:string}>('SELECT tasks FROM agy_chat_meta WHERE session_id=?',id)?.tasks;if(tasks&&JSON.parse(tasks).some((t:any)=>['observed','running'].includes(t.state)))throw new HttpError(409,'后台状态尚未确认结束');return s;}
 capture(id:string):SavedView{const r=this.service.runtimes.get(id);if(r)this.service.flush(id,r);const st=this.service.store;return {messages:st.all<{data:string}>('SELECT data FROM agy_chat_messages WHERE session_id=? ORDER BY rowid',id).map(v=>JSON.parse(v.data)),meta:st.one<{data:string;tasks:string}>('SELECT data,tasks FROM agy_chat_meta WHERE session_id=?',id)||null,approvals:st.all<any>('SELECT * FROM agy_chat_approvals WHERE session_id=? ORDER BY rowid',id),runId:this.currentRun(id)?.id||null,accountId:this.service.nativeOwner(id)};}
 private revision(id:string){return hash(JSON.stringify([this.service.row(id),this.capture(id),this.currentRun(id)]));}
 private async connection(id:string){if(this.clients.size>=3)throw new HttpError(429,'历史控制正在处理，请稍后再试');const s=this.idle(id);if(!s.native_id)throw new HttpError(409,'会话尚未建立原生历史');const cwd=this.service.store.workspace(s.workspace_id)!.path,owner=this.service.nativeOwner(id),home=owner?this.service.accounts.home(owner):homedir();if(owner)this.service.accounts.get(owner);const client=await this.native({config:this.service.config,cwd,home,nativeId:s.native_id});this.clients.add(client);return client;}
 private async closeClient(client:NativeAgyHistoryConnection){await client.close();this.clients.delete(client);}
 mapPoints(trajectory:NativeAgyTrajectory,view:SavedView,direct=false):AgyHistoryPoint[]{
  // App-generated seamless continuation inputs are native implementation
  // details: never page messages and never rewind points.
  let hidden=new Set<string>();try{hidden=new Set<string>(JSON.parse(view.meta?.data||'{}').hiddenInputs||[]);}catch{}
  const raw=trajectory.steps.map((step,index)=>({step,index,key:trajectory.id+':'+index,text:nativeAgyText(step)})).filter(x=>x.step.type==='CORTEX_STEP_TYPE_USER_INPUT'&&x.text&&!hidden.has(x.key));
  const users=view.messages.filter(m=>m.role==='user'&&!m.parent&&!m.undelivered).map(m=>({...m}));
  // Legacy output IDs are native stream receipts, not text similarity. The
  // first root output in a run identifies the immediately preceding input.
  // Only the first page input of that run can acquire this anchor, and its
  // complete text and the actual native output step must both match.
  const firstPage=new Map<string,ChatMessage>();for(const m of users)if(!firstPage.has(m.runId))firstPage.set(m.runId,m);
  const exact=raw.length===users.length&&raw.every((r,i)=>r.text===userText(users[i])&&(!users[i].nativeId||users[i].nativeId===r.key));
  for(const m of firstPage.values())if(!m.nativeId&&!exact){
    const prefix=m.runId+':'+trajectory.id+':';
    const indices=view.messages.filter(a=>a.role==='assistant'&&!a.parent&&a.runId===m.runId&&a.id.startsWith(prefix)).filter(a=>{const i=Number(a.id.slice(prefix.length)),step=trajectory.steps[i];if(!Number.isSafeInteger(i)||i<0||!step||step.type==='CORTEX_STEP_TYPE_USER_INPUT')return false;const body=userText(a);return !body||step.plannerResponse?.response===body;}).map(a=>Number(a.id.slice(prefix.length)));
    if(indices.length){const first=Math.min(...indices),r=raw.findLast(r=>r.index<first);if(r&&r.text===userText(m))m.nativeId=r.key;}
  }
  const answered=new Set(view.messages.filter(m=>m.role==='assistant').map(m=>m.runId));
  // Verified native IDs anchor the mapping; legacy unstamped messages whose run
  // produced no output may be skipped only if the alignment is unique.
  const mapped=alignAgyInputs(trajectory.id,raw.map(r=>({key:r.key,text:r.text})),users.map(m=>({id:m.id,text:userText(m),nativeId:m.nativeId,unconfirmed:!m.nativeId&&!answered.has(m.runId)})));
  const firstSubagent=trajectory.steps.findIndex(s=>!!s.invokeSubagent);
  return raw.map((r,i)=>{const m=mapped[i]?users.find(u=>u.id===mapped[i]):undefined,containsSubagents=!direct&&firstSubagent>=0&&firstSubagent<r.index;return {id:r.key,index:r.index,messageId:m?.id,text:m?displayText(m):r.text,...m&&messageAgyAttachments(m).length?{attachments:messageAgyAttachments(m)}:{},at:m?.at,canRewind:!!m&&!containsSubagents,reason:!m?'这条原生消息没有可核对的页面映射，未猜测回退位置':containsSubagents?'当前原生 CLI 不支持复制包含子代理执行记录的历史；可回退到调用子代理之前，原对话仍可继续。':undefined};});
 }
 /** Internal quota-boundary reconciliation, after the previous process has
  * exited. A missing stream event is not evidence that stdin was not accepted. */
 async confirmInput(id:string,messageId:string):Promise<string|undefined>{
  const r=this.service.runtimes.get(id);if(r?.driver?.alive)throw Error('原生执行器仍存活，不能核对失败输入');
  const s=this.service.row(id);if(!s.native_id)return;
  const owner=this.service.nativeOwner(id),client=await this.native({config:this.service.config,cwd:this.service.store.workspace(s.workspace_id)!.path,home:owner?this.service.accounts.home(owner):homedir(),nativeId:s.native_id});this.clients.add(client);
  try{const t=await client.read(s.native_id);if(t.status!=='CASCADE_RUN_STATUS_IDLE')throw Error('原生上下文尚未空闲，未重发任务');return this.mapPoints(t,this.capture(id)).find(p=>p.messageId===messageId)?.id;}finally{await this.closeClient(client);}
 }
 async points(id:string):Promise<AgyHistoryView>{return this.service.serial('history-read:'+id,async()=>{const s=this.idle(id);if(this.busy.has(id))throw new HttpError(409,'历史切换正在处理');if(!s.native_id)return {points:[],versions:this.versions(id),canChange:true};const revision=this.revision(id),client=await this.connection(id);try{const t=await client.read(s.native_id);if(this.revision(id)!==revision)throw new HttpError(409,'会话已更新，请重新打开历史');const idle=t.status==='CASCADE_RUN_STATUS_IDLE';return {points:this.mapPoints(t,this.capture(id)),versions:this.versions(id),canChange:idle,reason:idle?undefined:'原生会话尚未空闲'};}finally{await this.closeClient(client);}});}
 private makePreview(id:string,t:NativeAgyTrajectory,target:string):AgyRewindPreview {const point=this.mapPoints(t,this.capture(id)).find(p=>p.id===target||p.messageId===target);if(!point)throw new HttpError(409,'原生历史中没有对应消息');const view=this.capture(id),index=view.messages.findIndex(m=>m.id===point.messageId);return {point,canRewind:point.canRewind&&t.status==='CASCADE_RUN_STATUS_IDLE',reason:!point.canRewind?point.reason:t.status!=='CASCADE_RUN_STATUS_IDLE'?'原生会话尚未空闲':undefined,messagesAfter:index>=0?view.messages.length-index:0,nativeStepsAfter:t.steps.length-point.index,revision:hash(JSON.stringify([this.revision(id),t.fingerprint,point.id])),projectFilesPreserved:true,oldBranchPreserved:true};}
 async preview(id:string,target:string):Promise<AgyRewindPreview>{const s=this.idle(id),revision=this.revision(id),client=await this.connection(id);try{const t=await client.read(s.native_id!);if(this.revision(id)!==revision)throw new HttpError(409,'会话已更新，请重新预览');this.idle(id);return this.makePreview(id,t,target);}finally{await this.closeClient(client);}}
 private saveCurrent(id:string,captured?:SavedView){const st=this.service.store,s=this.service.row(id),view=captured||this.capture(id),head=st.one<{version_id:string}>('SELECT version_id FROM agy_chat_history WHERE session_id=?',id);if(head)st.exec('UPDATE agy_chat_versions SET native_id=?,account_id=?,data=? WHERE id=?',s.native_id,view.accountId,JSON.stringify(view),head.version_id);else{const v=randomUUID();st.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',v,id,s.native_id,view.accountId,'原始分支',Date.now(),JSON.stringify(view));st.exec('INSERT INTO agy_chat_history VALUES(?,?,?)',id,v,view.runId);}}
 private replace(id:string,versionId:string,nativeId:string|null,view:SavedView){const st=this.service.store,intent=this.service.row(id),routedAccount=intent.account_mode==='manual'?(intent.account_id||null):view.accountId;if(nativeId)this.service.owners.record(nativeId,view.accountId,'verified-history-branch');st.exec('DELETE FROM agy_chat_messages WHERE session_id=?',id);for(const m of view.messages)st.exec('INSERT INTO agy_chat_messages VALUES(?,?,?,?,?)',m.id,id,m.runId,m.at,JSON.stringify(m));st.exec('DELETE FROM agy_chat_meta WHERE session_id=?',id);if(view.meta)st.exec('INSERT INTO agy_chat_meta VALUES(?,?,?)',id,view.meta.data,view.meta.tasks);st.exec('DELETE FROM agy_chat_approvals WHERE session_id=?',id);for(const a of view.approvals)st.exec('INSERT INTO agy_chat_approvals VALUES(?,?,?,?,?)',a.id,id,a.run_id,a.state,a.data);st.exec('UPDATE agy_chats SET native_id=?,account_id=?,revision=revision+1,updated_at=? WHERE id=?',nativeId,routedAccount,Date.now(),id);st.exec('UPDATE agy_chat_history SET version_id=?,run_id=? WHERE session_id=?',versionId,view.runId,id);}
 /** Called only after a target worker has passed native identity and full-history
  * verification. The caller owns send-admission + the session lease.
  * Seamless routing: the verified complete fork in the target HOME becomes the
  * native head of the SAME logical conversation. No user-visible branch/version
  * is created; the source native conversation is untouched and recorded in
  * agy_native_lineage. The copied prefix keeps its step indices, so verified
  * native message keys are remapped by prefix and stay rewindable. */
 commitRoute(id:string,nativeId:string,accountId:string|null,previous:SavedView):void {
  const st=this.service.store,session=this.service.row(id),current=this.capture(id),oldNative=session.native_id;
  if(!oldNative||oldNative===nativeId)throw Error('跨账号历史切换必须使用已验证的新分支');
  const remap=(key:string)=>key.startsWith(oldNative+':')?nativeId+key.slice(oldNative.length):key;
  let meta:any={};try{meta=JSON.parse(current.meta?.data||'{}');}catch{}
  const data=JSON.stringify({...meta,nativeId,...(Array.isArray(meta.hiddenInputs)?{hiddenInputs:meta.hiddenInputs.map(remap)}:{})});
  st.transaction(()=>{
   this.service.owners.record(nativeId,accountId,'verified-history-branch');
   st.exec('INSERT INTO agy_native_lineage(session_id,from_native,to_native,from_account,to_account,created_at) VALUES(?,?,?,?,?,?)',id,oldNative,nativeId,previous.accountId,accountId,Date.now());
   for(const m of current.messages)if(m.nativeId?.startsWith(oldNative+':'))st.exec('UPDATE agy_chat_messages SET data=? WHERE id=? AND session_id=?',JSON.stringify({...m,nativeId:remap(m.nativeId)}),m.id,id);
   st.exec('INSERT INTO agy_chat_meta VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET data=excluded.data',id,data,current.meta?.tasks||'[]');
   st.exec('UPDATE agy_chats SET native_id=?,account_id=?,updated_at=? WHERE id=?',nativeId,accountId,Date.now(),id);
   const head=st.one<{version_id:string}>('SELECT version_id FROM agy_chat_history WHERE session_id=?',id);
   if(head)st.exec('UPDATE agy_chat_versions SET native_id=?,account_id=?,data=? WHERE id=?',nativeId,accountId,JSON.stringify({...current,accountId,messages:current.messages.map(m=>({...m,...m.nativeId?{nativeId:remap(m.nativeId)}:{}})),meta:{data,tasks:current.meta?.tasks||'[]'}}),head.version_id);
  });
  this.service.events.publish(null,null,'agy_sessions_changed',{id},true);
 }
 private async locked<T>(id:string,operation:()=>Promise<T>):Promise<T>{return this.service.serial('send-admission',()=>this.service.serial(id,async()=>{const s=this.idle(id);this.service.assertWorkspace(id);const path=this.service.store.workspace(s.workspace_id)!.path,key='agy-history:'+id;
  if(this.service.pi.reconfiguring||[...this.service.pi.locks.values()].some(p=>pathsOverlap(path,p)))throw new HttpError(409,'工作区正在执行其他任务，请稍后');this.busy.add(id);this.service.pi.locks.set(key,path);try{return await operation();}finally{this.busy.delete(id);this.service.pi.locks.delete(key);this.service.pi.pump();}
 }));}
 async rewind(id:string,b:{operation_id:string;target:string;expected_revision:string}):Promise<AgyRewindReceipt>{const s=this.service;return this.locked(id,async()=>{const previous=s.duplicate(b.operation_id,id,'rewind',b);if(previous)return {...previous,replayed:true};const session=this.idle(id),initial=this.revision(id);const client=await this.connection(id);let reserved=false,clone:string|undefined;
  try{const source=await client.read(session.native_id!);if(this.revision(id)!==initial)throw new HttpError(409,'会话变化，请重新预览');const p=this.makePreview(id,source,b.target);if(!p.canRewind)throw new HttpError(409,p.reason||'不能回退');if(p.revision!==b.expected_revision)throw new HttpError(409,'原生或页面历史变化，请重新预览');
   await s.release(id);this.idle(id);if(this.revision(id)!==initial)throw new HttpError(409,'关闭执行器期间收到新记录，请重新预览');s.reserve(b.operation_id,id,'rewind',b);reserved=true;const old=this.capture(id),position=old.messages.findIndex(m=>m.id===p.point.messageId);if(position<0)throw Error('缺少精确消息边界');
   if(p.point.index>0){const prefix={...source,steps:source.steps.slice(0,p.point.index)};clone=await client.forkAll(prefix);s.store.exec('UPDATE agy_chat_ops SET result=? WHERE id=?',JSON.stringify({nativeForkId:clone,originalNativeId:source.id,targetStep:p.point.index}),b.operation_id);const full=await client.read(clone);if(full.steps.length<p.point.index||prefix.steps.some((step,i)=>nativeAgyStepPayload(step)!==nativeAgyStepPayload(full.steps[i])))throw Error('原生复制的上下文不一致，未切换会话');
    await client.rewindConversation(clone,p.point.index-1,source);let fork=await client.read(clone);for(let i=0;i<25&&(fork.steps.length!==p.point.index||fork.status!=='CASCADE_RUN_STATUS_IDLE');i++){await sleep(120);fork=await client.read(clone);}if(fork.status!=='CASCADE_RUN_STATUS_IDLE'||fork.steps.length!==p.point.index||fork.steps.some((step,i)=>nativeAgyStepPayload(step)!==nativeAgyStepPayload(source.steps[i])))throw Error('原生回退边界未通过核对，未切换会话');
   }
   const unchanged=await client.read(source.id);if(unchanged.fingerprint!==source.fingerprint||this.revision(id)!==initial)throw Error('原始会话在操作期间发生变化，未切换页面');
   // Ensure the control process has actually exited before allowing a normal
   // worker to resume the newly selected native conversation.
   await this.closeClient(client);this.idle(id);const pointMap=new Map(this.mapPoints(source,old).filter(x=>x.messageId).map(x=>[x.messageId!,x.index]));const messages=old.messages.slice(0,position).map(m=>({...m,live:false,...(pointMap.has(m.id)&&clone?{nativeId:clone+':'+pointMap.get(m.id)}:{})}));const runs=new Set(messages.map(m=>m.runId));const view:SavedView={messages,runId:messages.at(-1)?.runId||null,accountId:old.accountId,meta:{data:JSON.stringify({tools:[],nativeId:clone||undefined,fullyIdle:true,hiddenInputs:(JSON.parse(old.meta?.data||'{}').hiddenInputs||[]).filter((key:string)=>key.startsWith(source.id+':')&&Number(key.slice(source.id.length+1))<p.point.index).map((key:string)=>clone+key.slice(source.id.length))}),tasks:'[]'},approvals:old.approvals.filter(a=>runs.has(a.run_id))};const versionId=randomUUID(),receipt:AgyRewindReceipt={id,operationId:b.operation_id,versionId,draft:p.point.text,...p.point.attachments?{attachments:p.point.attachments}:{},taskSubmitted:false,projectFilesPreserved:true,oldBranchPreserved:true};
   s.store.transaction(()=>{this.saveCurrent(id);s.store.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',versionId,id,clone||null,view.accountId,'回退：'+p.point.text.slice(0,45),Date.now(),JSON.stringify(view));this.replace(id,versionId,clone||null,view);s.done(b.operation_id,receipt);});s.events.publish(null,null,'agy_sessions_changed',{id,historyChanged:true},true);return receipt;
  }catch(error){let stopped=false;try{await this.closeClient(client);stopped=true;}catch{}if(reserved){const record=s.store.one<{state:string;result:string|null}>('SELECT state,result FROM agy_chat_ops WHERE id=?',b.operation_id);if(record&&record.state!=='done'){const unchanged=stopped&&s.row(id).native_id===session.native_id;const details={...(record.result?JSON.parse(record.result):{}),currentBranchUnchanged:unchanged,taskSubmitted:false};s.store.exec('UPDATE agy_chat_ops SET state=?,result=? WHERE id=?',unchanged?'failed':'uncertain',JSON.stringify(details),b.operation_id);}}throw error;}finally{if(this.clients.has(client))await this.closeClient(client);}
 });}
 async switchVersion(id:string,b:{operation_id:string;version_id:string;revision:number}):Promise<AgyRewindReceipt>{const s=this.service;return this.locked(id,async()=>{const prior=s.duplicate(b.operation_id,id,'history-switch',b);if(prior)return {...prior,replayed:true};const session=this.idle(id);if(session.revision!==b.revision)throw new HttpError(409,'会话已变化，请刷新');const version=s.store.one<any>('SELECT * FROM agy_chat_versions WHERE id=? AND session_id=?',b.version_id,id);if(!version)throw new HttpError(404,'此分支不属于当前会话');const current=s.store.one<{version_id:string}>('SELECT version_id FROM agy_chat_history WHERE session_id=?',id);if(current?.version_id===version.id){const noChange:AgyRewindReceipt={id,operationId:b.operation_id,versionId:version.id,taskSubmitted:false,projectFilesPreserved:true,oldBranchPreserved:true};s.store.transaction(()=>{s.reserve(b.operation_id,id,'history-switch',b);s.done(b.operation_id,noChange);});return noChange;}if(version.native_id){const ctx={config:s.config,cwd:s.store.workspace(session.workspace_id)!.path,home:version.account_id?s.accounts.home(version.account_id):homedir(),nativeId:version.native_id};if(version.account_id)s.accounts.get(version.account_id);const control=await this.native(ctx);this.clients.add(control);try{const native=await control.read(version.native_id);if(native.status!=='CASCADE_RUN_STATUS_IDLE')throw new HttpError(409,'所选原生分支正在执行，不能切换');}finally{await this.closeClient(control);}}await s.release(id);this.idle(id);if(this.service.row(id).revision!==b.revision)throw new HttpError(409,'会话已变化');s.reserve(b.operation_id,id,'history-switch',b);const receipt:AgyRewindReceipt={id,operationId:b.operation_id,versionId:version.id,taskSubmitted:false,projectFilesPreserved:true,oldBranchPreserved:true};s.store.transaction(()=>{this.saveCurrent(id);this.replace(id,version.id,version.native_id,JSON.parse(version.data));s.done(b.operation_id,receipt);});s.events.publish(null,null,'agy_sessions_changed',{id,historyChanged:true},true);return receipt;});}
 async close(){this.closed=true;for(const client of this.clients)await this.closeClient(client).catch(()=>{});}
}
