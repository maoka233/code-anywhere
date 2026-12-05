import {AdmissionGate} from './admission-gate.js';
import {AgyAttachments,type AgyImageBatch} from './agy-attachments.js';
import {agyAttachmentCompatibility} from './agy-attachment-compatibility.js';
import {agyHistoryCompatibility} from './agy-history-compatibility.js';
import {NativeAgyHistoryClient} from './agy-native-history.js';
import {verifyAgyMedia} from './agy-native-media.js';
import {AgyNativeUndo} from './agy-native-undo.js';
import {AgyModelControlCache} from './agy-model-controls.js';
import {defaultAgyModelControl} from '../shared/agy-model-controls.js';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {Store, hash} from './store.js';
import {Events} from './events.js';
import {HttpError, pathsOverlap, type Manager} from './manager.js';
import type {Config} from './config.js';
import {NativeAgyDriver, agyExecutable, probeAgy, safeAgyError, type AgyDriver, type AgyDriverFactory} from './agy-driver.js';
import {AgyEventProjector} from './agy-events.js';
import {assessAgyTurnResult,agyResultFingerprint,isIsolatedAgyError,type AgyTurnResultEvidence,type AgyStopProof} from './agy-turn-result.js';
import {AgyHistoryConflictError} from './agy-shared-history.js';
import {agyQuotaExhausted,agyQuotaResetAt,AGY_SEAMLESS_CONTINUE,addAgyUsage} from './agy-continuity.js';
import {nativeBackgroundPaths,agyBusyPaths,agySessionPaths} from './agy-workspace.js';
import {realpathSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {agyLaunchSchema,defaultAgyLaunch,type AgyLaunchOptions} from '../shared/agy-controls.js';
import {AgyAccounts} from './agy-accounts.js';
import {AgyHistory,type SavedView} from './agy-history.js';
import {AgyNativeOwners} from './agy-native-owners.js';
import type {AgyNativeTransfer} from './agy-native-transfer.js';
import {AgySharedHistory,type SharedHistoryResult} from './agy-shared-history.js';
import type {AgyAccount} from '../shared/agy-accounts.js';
import type {AgyPulse} from '../shared/agy-live-sync.js';
import {accountCanUse} from '../shared/agy-accounts.js';
const nativePath=(path:string)=>{try{return realpathSync(path.startsWith('file:')?fileURLToPath(path):path);}catch{return path;}};
import type {AgyHookInput, AgyHookDecision} from './agy-hooks.js';
import {applyAgyPatch, agyRunning, agyUsageDelta, type AgySession, type AgyRun, type AgySnapshot, type AgyPatch, type AgyApproval, type AgyUsage, type AgyStatus} from '../shared/agy.js';
import type {ChatMessage} from '../shared/claude-chat.js';

interface Runtime {
  imageBatch?:AgyImageBatch;attachmentIds?:string[];
  resultToken?:symbol;stopProof?:AgyStopProof;
  inputSubmitted?:boolean;attemptedAccounts?:Set<string>;failoverToken?:symbol;runUsage?:AgyUsage;
  driver?:AgyDriver; ready:Promise<void>; view:AgySnapshot; runId:string|null;
  projector:AgyEventProjector; patches:AgyPatch[]; timer?:ReturnType<typeof setTimeout>;
  lastUsed:number; stopping:boolean; uncertain:boolean; denied?:string; counters?:AgyUsage; children:Set<string>;
  injections:string[]; toolInjections:Array<Record<string,unknown>>; reviewedArtifacts:Set<string>; accountId?:string; currentInput?:string; failoverCount:number; sideEffectSeen:boolean; failovering?:boolean; pendingAccountId?:string|null; initialized?:boolean; generation?:symbol; preparing?:boolean;
}
interface Pending {approval:AgyApproval; runtime:Runtime; promise:Promise<AgyHookDecision>; resolve:(d:AgyHookDecision)=>void; cancel:()=>void;}
const states="('starting','running','waiting','stopping')";
const cleanup=(preserved=0)=>({complete:true,pendingFiles:0,removedFiles:0,removedBytes:0,preservedFiles:preserved,missingFiles:0});
export class AgyChats {
  readonly nativeUndo:AgyNativeUndo;readonly attachments:AgyAttachments;
  readonly owners:AgyNativeOwners;
  readonly sharedHistory:AgySharedHistory;
  nativeTransfer:AgyNativeTransfer=request=>this.sharedHistory.transfer(request);
  nativeOwner(id:string):string|null {try{return this.owners.owner(this.row(id));}catch(e){throw new HttpError(409,safeAgyError(e));}}
  readonly modelControls=new AgyModelControlCache();
  async modelControl(id:string){const s=this.row(id);if(!s.model)return defaultAgyModelControl();const bound=s.account_id?this.accounts.list().find(a=>a.id===s.account_id):undefined;const a=s.account_mode==='manual'?bound:bound&&accountCanUse(bound,s.model)?bound:this.accounts.choose(s.model);if(this.accounts.list().length&&(!a||!accountCanUse(a,s.model)))throw new HttpError(409,'当前没有可用于此型号的账号，无法确认推理档位');const executable=agyExecutable(this.config);if(!executable)throw new HttpError(409,'原生程序不可用');return this.modelControls.get(executable,s.model,a?this.accounts.home(a.id):homedir());}
  private driverModelControl(model:string,home:string){const executable=agyExecutable(this.config);if(!executable)throw new HttpError(409,'原生程序不可用');return this.modelControls.get(executable,model,home);}
  readonly runtimes=new Map<string,Runtime>(); readonly pending=new Map<string,Pending>();
  private readonly admission=new AdmissionGate();
  private locks=new Map<string,Promise<unknown>>(); private timer:ReturnType<typeof setInterval>;
  closed=false; private closing=false; private readonly customFactory:boolean; readonly factory:AgyDriverFactory;
  authentication:AgyStatus['authentication']='not_checked';hookObserved=false;readonly accounts:AgyAccounts;readonly history:AgyHistory;private statusCache?:{at:number;value:Promise<AgyStatus>};
  private warmingAttachments?:Promise<void>; private warmingHistory?:Promise<void>;
  constructor(readonly config:Config,readonly store:Store,readonly events:Events,readonly pi:Manager,
    factory?:AgyDriverFactory) {
    this.customFactory=!!factory;this.factory=factory||(ctx=>new NativeAgyDriver(ctx));
    this.accounts=new AgyAccounts(config,store);this.attachments=new AgyAttachments(config,store);
    this.accounts.monitor.onChanged=id=>{if(!this.closed)this.events.publish(null,null,'agy_accounts_changed',{id},true);};
    this.accounts.monitor.isBusy=accountId=>[...this.runtimes.values()].some(r=>(r.accountId||r.view.session.account_id)===accountId&&(!!r.runId||r.preparing||r.uncertain||this.background(r)));
    store.db.exec('CREATE TABLE IF NOT EXISTS agy_chat_settings(session_id TEXT PRIMARY KEY,data TEXT NOT NULL)');
    store.db.exec(`CREATE TABLE IF NOT EXISTS agy_chats(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),title TEXT NOT NULL,native_id TEXT,model TEXT NOT NULL,effort TEXT NOT NULL,permission_mode TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS agy_chat_runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,operation_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,started_at INTEGER NOT NULL,ended_at INTEGER,error TEXT,last_activity INTEGER NOT NULL,phase TEXT NOT NULL,cost REAL,usage TEXT,native_status TEXT);
      CREATE INDEX IF NOT EXISTS agy_runs_session ON agy_chat_runs(session_id,started_at);
      CREATE TABLE IF NOT EXISTS agy_chat_ops(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,kind TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS agy_chat_messages(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,run_id TEXT NOT NULL,at INTEGER NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS agy_messages_session ON agy_chat_messages(session_id,at,id);
      CREATE TABLE IF NOT EXISTS agy_chat_meta(session_id TEXT PRIMARY KEY,data TEXT NOT NULL,tasks TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agy_chat_approvals(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,run_id TEXT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deleted_agy_chats(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,digest TEXT NOT NULL,deleted_at INTEGER NOT NULL,receipt TEXT NOT NULL);`);
    try{store.db.exec('ALTER TABLE agy_chats ADD COLUMN account_id TEXT')}catch{}
    if(!store.all<{name:string}>('PRAGMA table_info(agy_chats)').some(c=>c.name==='account_mode')){
      store.db.exec("ALTER TABLE agy_chats ADD COLUMN account_mode TEXT NOT NULL DEFAULT 'auto'");
      for(const s of store.all<{id:string}>('SELECT id FROM agy_chats')){
        const op=store.one<{result:string}>("SELECT result FROM agy_chat_ops WHERE session_id=? AND kind='account' AND state='done' ORDER BY rowid DESC LIMIT 1",s.id);
        if(op){try{if(JSON.parse(op.result).account_id)store.exec("UPDATE agy_chats SET account_mode='manual' WHERE id=?",s.id);}catch{}}
      }
    }
    store.exec(`UPDATE agy_chat_runs SET state='interrupted',ended_at=?,error='宿主中断；未自动重发，请核对原生历史后继续。' WHERE state IN ${states}`,Date.now());
    store.exec("UPDATE agy_chat_ops SET state='uncertain' WHERE state='pending'");
    for(const row of store.all<{id:string;data:string}>("SELECT id,data FROM agy_chat_approvals WHERE state='pending'")){
      const a=JSON.parse(row.data);a.state='cancelled';store.exec("UPDATE agy_chat_approvals SET state='cancelled',data=? WHERE id=?",JSON.stringify(a),row.id);
    }
    for(const row of store.all<{session_id:string;data:string;tasks:string}>('SELECT * FROM agy_chat_meta')){
      const tasks=JSON.parse(row.tasks);if(tasks.some((t:any)=>['running','observed'].includes(t.state)))store.exec('UPDATE agy_chat_meta SET tasks=? WHERE session_id=?',JSON.stringify(tasks.map((t:any)=>['running','observed'].includes(t.state)?{...t,state:'interrupted'}:t)),row.session_id);
    }
    store.db.exec('CREATE TABLE IF NOT EXISTS agy_run_result_receipts(run_id TEXT NOT NULL,input_key TEXT NOT NULL,account_id TEXT,created_at INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(run_id,input_key))');
    this.history=new AgyHistory(this);this.owners=new AgyNativeOwners(store);this.sharedHistory=new AgySharedHistory(config,store,this.owners);this.nativeUndo=new AgyNativeUndo(this);
    this.timer=setInterval(()=>{for(const [id,r] of this.runtimes)if(!r.runId&&!r.uncertain&&!this.background(r)&&Date.now()-r.lastUsed>config.idleMs)void this.release(id).catch(()=>{});},30000);this.timer.unref();
  }
  async serial<T>(key:string,fn:()=>Promise<T>):Promise<T>{if(key==='send-admission')return this.admission.exclusive(fn);const prior=this.locks.get(key)||Promise.resolve();const next=prior.catch(()=>{}).then(fn);this.locks.set(key,next);try{return await next;}finally{if(this.locks.get(key)===next)this.locks.delete(key);}}
  row(id:string):AgySession {const s=this.store.one<AgySession>('SELECT * FROM agy_chats WHERE id=?',id);if(!s)throw new HttpError(this.store.one('SELECT id FROM deleted_agy_chats WHERE id=?',id)?410:404,'Antigravity 会话不存在或已删除');const config=this.store.one<{data:string}>('SELECT data FROM agy_chat_settings WHERE session_id=?',id);return {...s,launch:config?agyLaunchSchema.parse(JSON.parse(config.data)):defaultAgyLaunch()};}
  list(){return this.store.all<AgySession>('SELECT * FROM agy_chats ORDER BY updated_at DESC,id').map(s=>this.row(s.id));}
  run(id:string){return this.store.one<AgyRun>('SELECT * FROM agy_chat_runs WHERE id=?',id)!;}
  active(id:string){return this.store.one<AgyRun>(`SELECT * FROM agy_chat_runs WHERE session_id=? AND state IN ${states} ORDER BY started_at DESC LIMIT 1`,id);}
  background(r:Runtime){return r.view.tasks.some(t=>['observed','running'].includes(t.state))&&r.view.metadata.fullyIdle!==true;}
  private warmCompatibility(executable:string):{attachments:Promise<void>;history:Promise<void>}{
    if(!this.warmingAttachments){
      this.warmingAttachments=NativeAgyDriver.verifyInstalledAttachments(this.config).then(()=>{
        this.statusCache=undefined;if(!this.closed)this.events.publish(null,null,'agy_sessions_changed',{compatibilityChanged:true},true);
      },()=>{}).finally(()=>{this.warmingAttachments=undefined;});
    }
    if(!this.warmingHistory){
      this.warmingHistory=agyHistoryCompatibility.isVerified(this.config,executable).then(async ok=>{
        if(ok||this.closing)return;
        await NativeAgyHistoryClient.verifyInstalled(this.config);
        this.statusCache=undefined;if(!this.closed)this.events.publish(null,null,'agy_sessions_changed',{compatibilityChanged:true},true);
      },()=>{}).finally(()=>{this.warmingHistory=undefined;});
    }
    return {attachments:this.warmingAttachments,history:this.warmingHistory};
  }
  async status(models=false){const accounts=this.accounts.list(),pooled=accounts.length>0;let status:AgyStatus;
    if(pooled){if(!this.statusCache||Date.now()-this.statusCache.at>60000)this.statusCache={at:Date.now(),value:probeAgy(this.config,false)};status=await this.statusCache.value;}
    else status=await probeAgy(this.config,models);
    let images=status.capabilities.images,fileRewind=status.capabilities.fileRewind;
    if(status.protocolReady&&status.executable){
      [images,fileRewind]=await Promise.all([
        agyAttachmentCompatibility.isVerified(this.config,status.executable),
        agyHistoryCompatibility.isVerified(this.config,status.executable),
      ]);
      if(!this.customFactory&&!this.closing&&models&&(!images||!fileRewind)){
        const jobs=this.warmCompatibility(status.executable);
        if(!images){
          await Promise.race([jobs.attachments,new Promise<void>(resolve=>{const t=setTimeout(resolve,18000);t.unref();})]);
          images=await agyAttachmentCompatibility.isVerified(this.config,status.executable);
        }
        fileRewind=await agyHistoryCompatibility.isVerified(this.config,status.executable);
      }
    }
    return {...status,models:pooled?this.accounts.models():status.models,modelSource:pooled?'account_pool':'native_home',authentication:this.authentication,
      capabilities:{...status.capabilities,images:status.protocolReady&&images,fileRewind:status.protocolReady&&fileRewind,hookBridge:this.hookObserved?'observed' as const:'unverified' as const},
      compatibility:{history:agyHistoryCompatibility.status(this.config).state,attachments:agyAttachmentCompatibility.status(this.config).state}};
  }
  create(b:{id:string;workspace_id:string;title?:string}):AgySession {
    if(this.store.one('SELECT id FROM deleted_agy_chats WHERE id=?',b.id))throw new HttpError(410,'会话已删除，不会重新创建');
    const old=this.store.one<AgySession>('SELECT * FROM agy_chats WHERE id=?',b.id);
    if(old){if(old.workspace_id!==b.workspace_id)throw new HttpError(409,'会话编号已被其他工作区使用');return old;}
    for(const table of ['sessions','claude_chats'])if(this.store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",table)&&this.store.one(`SELECT id FROM ${table} WHERE id=?`,b.id))throw new HttpError(409,'会话编号已被其他引擎使用');
    this.store.assertWorkspaceMutable(b.workspace_id);const now=Date.now();
    this.store.exec('INSERT INTO agy_chats(id,workspace_id,title,native_id,model,effort,permission_mode,archived,created_at,updated_at,revision,account_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',b.id,b.workspace_id,b.title||'新对话',null,'','auto','native',0,now,now,1,null);
    this.events.publish(null,null,'agy_sessions_changed',{id:b.id},true);return this.row(b.id);
  }
  operation(id:string,operation:string){this.row(id);const row=this.store.one<any>('SELECT state,result FROM agy_chat_ops WHERE id=? AND session_id=?',operation,id);return row?{state:row.state,result:row.result?JSON.parse(row.result):null}:{state:'not_started'};}
  duplicate(op:string,id:string,kind:string,body:unknown):any {
    const previous=this.store.one<any>('SELECT * FROM agy_chat_ops WHERE id=?',op);if(!previous)return;
    if(previous.session_id!==id||previous.kind!==kind||previous.digest!==hash(JSON.stringify(body)))throw new HttpError(409,'相同操作编号不能用于不同请求');
    if(previous.state!=='done')throw new HttpError(409,'上次操作结果待核对，不会重新派发');return {...JSON.parse(previous.result),duplicate:true};
  }
  reserve(op:string,id:string,kind:string,body:unknown){if(this.store.one('SELECT operation_id FROM retired_operations WHERE operation_id=?',op))throw new HttpError(410,'操作所属会话已删除，不会再次执行');this.store.exec('INSERT INTO agy_chat_ops VALUES(?,?,?,?,?,?)',op,id,kind,hash(JSON.stringify(body)),'pending',null);}
  done<T>(op:string,value:T):T{this.store.exec("UPDATE agy_chat_ops SET state='done',result=? WHERE id=?",JSON.stringify(value),op);return value;}
  pulse(id:string):AgyPulse {
    const s=this.row(id),r=this.runtimes.get(id);if(r)this.flush(id,r);this.events.flush();
    const run=this.history.currentRun(id);
    const cursor=Number(this.store.one<{seq:number}>('SELECT COALESCE(MAX(seq),0) seq FROM events WHERE session_id=?',id)?.seq||0);
    return {sessionId:id,cursor,revision:s.revision,sessionUpdatedAt:s.updated_at,runId:run?.id||null,runState:run?.state||null,phase:run?.phase||null,lastActivity:run?.last_activity??null};
  }
  snapshot(id:string):AgySnapshot {
    const r=this.runtimes.get(id);if(r)this.flush(id,r);
    const meta=this.store.one<{data:string;tasks:string}>('SELECT * FROM agy_chat_meta WHERE session_id=?',id);
    const rows=this.store.all<{data:string}>('SELECT data FROM agy_chat_messages WHERE session_id=? ORDER BY rowid DESC LIMIT 201',id);
    this.events.flush();
    return {session:this.row(id),workspace:this.store.workspace(this.row(id).workspace_id)!,
      run:this.history.currentRun(id),
      messages:rows.slice(0,200).reverse().map(row=>JSON.parse(row.data)),tasks:meta?JSON.parse(meta.tasks):[],metadata:{...(meta?JSON.parse(meta.data):{tools:[]}),nativeUndoPending:this.nativeUndo?.pending(id)},
      approvals:this.store.all<{data:string}>('SELECT data FROM agy_chat_approvals WHERE session_id=? ORDER BY rowid DESC LIMIT 50',id).reverse().map(row=>JSON.parse(row.data)),cursor:this.store.cursor(),hasMore:rows.length>200};
  }
  patch(id:string,r:Runtime,p:AgyPatch){if(this.closed||this.runtimes.get(id)!==r)return;r.view=applyAgyPatch(r.view,p);r.patches.push(p);r.timer??=setTimeout(()=>this.flush(id,r),80);}
  flush(id:string,r:Runtime){clearTimeout(r.timer);r.timer=undefined;if(!r.patches.length)return;const patches=r.patches.splice(0);
    const dirty=new Set<string>();for(const p of patches){if(p.type==='message')dirty.add(p.message.id);else if(['block','delta','done','identity'].includes(p.type))dirty.add((p as any).id);}
    this.store.transaction(()=>{
      for(const m of r.view.messages)if(dirty.has(m.id))this.store.exec('INSERT INTO agy_chat_messages VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',m.id,id,m.runId,m.at,JSON.stringify(m));
      for(const p of patches)if(p.type==='identity'&&!r.view.messages.some(m=>m.id===p.id)){
        const row=this.store.one<{data:string}>('SELECT data FROM agy_chat_messages WHERE id=? AND session_id=?',p.id,id);
        if(row){const m=JSON.parse(row.data);this.store.exec('UPDATE agy_chat_messages SET data=? WHERE id=? AND session_id=?',JSON.stringify({...m,nativeId:p.nativeId}),p.id,id);}
      }
      this.store.exec('INSERT INTO agy_chat_meta VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET data=excluded.data,tasks=excluded.tasks',id,JSON.stringify(r.view.metadata),JSON.stringify(r.view.tasks));
    });this.events.publish(id,r.runId,'agy_chat',{patches},true);
  }
  /** The prompt never reached native stdin: it can never be a native rewind
   * point and must not block alignment of later turns. */
  private markUndelivered(id:string,messageId:string){
    const row=this.store.one<{data:string}>('SELECT data FROM agy_chat_messages WHERE id=? AND session_id=?',messageId,id);if(!row)return;
    const message:ChatMessage={...JSON.parse(row.data),undelivered:true};if(message.role!=='user'||message.nativeId)return;
    const r=this.runtimes.get(id);if(r){this.patch(id,r,{type:'message',message});this.flush(id,r);}
    else{this.store.exec('UPDATE agy_chat_messages SET data=? WHERE id=?',JSON.stringify(message),messageId);this.events.publish(id,null,'agy_chat',{patches:[{type:'message',message}]},true);}
  }
  private notice(id:string,r:Runtime,value:string){const text=safeAgyError(value);if(/authentication required|authentication failed|unauthenticated|需要登录/i.test(text))this.authentication='required';
    if(r.runId&&agyQuotaExhausted(text)&&this.row(id).account_mode!=='manual'&&this.accounts.choose(this.row(id).model,[...(r.attemptedAccounts||[]),r.accountId||'']))return;
    this.patch(id,r,{type:'message',message:{id:randomUUID(),runId:r.runId||r.view.run?.id||'',role:'notice',at:Date.now(),blocks:[{type:'text',text}]}});
    if(/auto-denied|soft.denied|headless mode cannot prompt/i.test(text)){
      r.denied='agy 原生权限拒绝了工具操作；本轮没有完整执行。请调整原生许可规则，或明确开启本会话自动执行。';
      if(!r.runId&&r.view.run?.state==='completed'){this.store.exec("UPDATE agy_chat_runs SET state='failed',error=?,native_status='PERMISSION_DENIED' WHERE id=?",r.denied,r.view.run.id);this.patch(id,r,{type:'run',run:this.run(r.view.run.id)});}
    }
  }
  private phase(id:string,r:Runtime,phase:string){if(!r.runId)return;const now=Date.now();if(r.view.run?.phase===phase&&now-r.view.run.last_activity<1000)return;
    this.store.exec('UPDATE agy_chat_runs SET last_activity=?,phase=? WHERE id=?',now,phase,r.runId);this.patch(id,r,{type:'run',run:this.run(r.runId)});
  }
  private identify(id:string,r:Runtime,native:unknown):boolean {
    if(typeof native!=='string'||!/^[a-zA-Z0-9_-]{1,160}$/.test(native))return false;
    const current=this.row(id).native_id;
    if(current&&current!==native)return false;
    if(!current){this.store.exec('UPDATE agy_chats SET native_id=? WHERE id=?',native,id);this.patch(id,r,{type:'session',session:this.row(id)});}
    const account=r.accountId||this.row(id).account_id||null,owner=this.owners.lookup(native);
    if(owner&&owner.account_id!==account){if(!this.sharedHistory.canUse(native,account))return false;}else this.owners.record(native,account);
    this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,nativeId:native}});return true;
  }
  private quotaError(value:unknown):boolean {return agyQuotaExhausted(value);}
  private chooseAccount(session:AgySession):AgyAccount|undefined {
    const bound=session.account_id?this.accounts.list().find(a=>a.id===session.account_id):undefined;
    const account=session.account_mode==='manual'?bound:bound&&accountCanUse(bound,session.model)?bound:this.accounts.choose(session.model);
    if(account&&!accountCanUse(account,session.model))throw new HttpError(409,'所选账号当前不能使用此模型；可切回自动路由或选择其他账号');
    if(this.accounts.list().length&&!account)throw new HttpError(409,'没有可用于此模型的 Antigravity 账号');return account;
  }
  /** No account/native binding changes and no stdin until target history and
   * native init have both been verified. All callbacks are generation-scoped. */
  private async activate(id:string,r:Runtime,account:AgyAccount|undefined,previous:SavedView):Promise<void>{
    const original=this.row(id),owner=this.nativeOwner(id),target=account?.id||null,generation=Symbol('agy-worker');
    const home=target?this.accounts.home(target):homedir(),cwd=this.store.workspace(original.workspace_id)!.path;
    let candidate={...original,account_id:target},activated=false,startupError:Error|undefined,driver:AgyDriver|undefined,shared:SharedHistoryResult|undefined;const queued:any[]=[];
    r.generation=generation;r.preparing=true;r.initialized=false;this.history.busy.add(id);
    const current=()=>!this.closed&&this.runtimes.get(id)===r&&r.generation===generation;
    try{
      if(original.native_id&&(owner!==target||this.sharedHistory.isShared(original.native_id))){
        this.phase(id,r,'正在准备完整上下文…');this.flush(id,r);
        const moved=await this.nativeTransfer({config:this.config,cwd,sourceHome:owner?this.accounts.home(owner):homedir(),targetHome:home,nativeId:original.native_id,isCancelled:()=>r.stopping||!current()});
        if((moved as SharedHistoryResult).continuity==='same-history')shared=moved as SharedHistoryResult;
        if(moved.sourceNativeId!==original.native_id||!moved.nativeId||moved.nativeId===original.native_id&&(!shared||!this.sharedHistory.canUse(original.native_id,target)))throw Error('原生迁移回执身份不匹配；新消息尚未发送');
        candidate={...candidate,native_id:moved.nativeId};
      }
      if(!current()||r.stopping)throw Error('账号切换在发送前已停止；新消息尚未发送');
      driver=this.factory({config:this.config,session:candidate,cwd,attachmentDirectory:this.attachments.directory(id),...account?{account:{id:account.id,home}}:{},
        modelControl:()=>this.driverModelControl(candidate.model,home),invalidateModelControl:()=>this.modelControls.invalidate(candidate.model,home),
        onEvent:e=>{if(!current())return;if(!activated){if(queued.length<50)queued.push(e);else startupError=Error('原生启动事件异常；新消息尚未发送');}else this.onEvent(id,r,e);},
        onNotice:text=>{if(current())this.notice(id,r,text);},
        onHook:(input,signal)=>current()&&activated?this.hook(id,r,input,signal):Promise.resolve({decision:'deny',reason:'原生上下文仍在校验，新任务尚未派发'}),
        onExit:error=>{if(!current())return;if(!activated){startupError=error||Error('原生进程在发送前退出');return;}if(r.runId)this.finish(id,r,'interrupted',safeAgyError(error));if(r.driver?.alive)r.uncertain=true;else void this.release(id).catch(()=>{});}});
      r.driver=driver;const meta=await driver.ready;
      if(startupError)throw startupError;
      if(queued.some(e=>e.event==='step_update'||e.event==='result'))throw Error('原生初始化期间出现未授权的任务事件；新消息尚未发送');
      if(!current()||r.stopping||!driver.alive)throw Error('原生执行器在派发前已经停止；新消息尚未发送');
      if(meta.nativeId&&candidate.native_id&&meta.nativeId!==candidate.native_id)throw Error('原生会话身份不匹配；新消息尚未发送');
      if(queued.some(e=>e.event==='init'&&candidate.native_id&&e.conversation_id!==candidate.native_id))throw Error('原生会话身份不匹配；新消息尚未发送');
      const latest=this.row(id);
      if(latest.revision!==original.revision||latest.native_id!==original.native_id||latest.account_id!==original.account_id||latest.account_mode!==original.account_mode)throw Error('会话在账号切换期间变化，新消息尚未发送');
      if(account&&!accountCanUse(this.accounts.get(account.id),candidate.model))throw Error('目标账号可用性已变化，新消息尚未发送');
      this.flush(id,r);
      if(candidate.native_id!==original.native_id){this.history.commitRoute(id,candidate.native_id!,target,previous);r.view=this.snapshot(id);}
      else if(original.account_id!==target)this.store.exec('UPDATE agy_chats SET account_id=? WHERE id=?',target,id);
      if(shared){
        const ids=new Set(shared.members.map(m=>m.id));for(const member of shared.members)if(member.id!==original.native_id)r.children.add(member.id);
        for(const task of r.view.tasks)if(ids.has(task.id)&&['observed','running'].includes(task.state))this.patch(id,r,{type:'task',task:{...task,state:'interrupted',summary:'原生已空闲，保留执行结果；未把未知结果标记成功'}});
        this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,fullyIdle:true}});
      }
      r.accountId=target||undefined;r.uncertain=false;activated=true;r.preparing=false;
      this.patch(id,r,{type:'session',session:this.row(id)});
      this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,version:meta.version,effort:meta.effectiveEffort??candidate.effort}});
      for(const e of queued)this.onEvent(id,r,e);
      this.flush(id,r);
    }catch(e){
      r.generation=undefined;
      try{await driver?.close();}catch{r.uncertain=true;}
      if(driver?.alive||/退出未确认/.test(safeAgyError(e)))r.uncertain=true;
      throw e;
    }finally{r.preparing=false;this.history.busy.delete(id);}
  }
  /** Initialization can fail for quota before stdin is ever submitted. Try
   * another eligible credential, once per account, without duplicating input. */
  private async activateInitial(id:string,r:Runtime,account:AgyAccount|undefined,previous:SavedView):Promise<void>{
    r.attemptedAccounts??=new Set();
    for(;;){
      if(account)r.attemptedAccounts.add(account.id);
      try{return await this.activate(id,r,account,previous);}
      catch(e){
        if(r.stopping||this.closed||r.uncertain||r.driver?.alive||!account||this.row(id).account_mode==='manual'||!(agyQuotaExhausted(e)||e instanceof AgyHistoryConflictError))throw e;
        if(agyQuotaExhausted(e))this.accounts.markExhausted(account.id,this.row(id).model||'*',agyQuotaResetAt(e));
        const next=this.accounts.choose(this.row(id).model,[...r.attemptedAccounts]);
        if(!next)throw Error('当前没有可用的备用账号；'+safeAgyError(e));
        r.driver=undefined;account=next;this.phase(id,r,'正在继续处理…');this.flush(id,r);
      }
    }
  }
  /** Auto routing continues from verified native input, never from absence of
   * an event. A completed tool is not executed again by the application. */
  private async failover(id:string,r:Runtime,error:string):Promise<void>{
    if(r.failovering||!r.runId)return;
    const session=this.row(id),from=r.accountId||session.account_id||undefined;
    r.attemptedAccounts??=new Set();if(from){r.attemptedAccounts.add(from);this.accounts.markExhausted(from,session.model||'*',agyQuotaResetAt(error));}
    if(this.background(r)||session.account_mode==='manual')return this.finish(id,r,'failed',error);
    const next=this.accounts.choose(session.model,[...r.attemptedAccounts]);
    if(!next)return this.finish(id,r,'failed','当前没有可用的备用账号；'+error);
    const token=Symbol('quota-transition');r.failoverToken=token;r.failovering=true;r.failoverCount++;this.phase(id,r,'正在继续处理…');this.flush(id,r);
    try{
      const prior=r.projector;let delivered=!!prior.inputKey;
      if(!r.currentInput)throw Error('缺少当前任务输入，未自动重发');
      r.generation=undefined;const old=r.driver;
      if(old){const stopped=await old.interrupt();if(!stopped.confirmed)throw Error('旧执行器退出未确认，未启动下一账号');await old.close();if(old.alive)throw Error('旧执行器退出未确认');}
      r.driver=undefined;
      if(!delivered&&r.inputSubmitted){
        const key=prior.currentInputId?await this.history.confirmInput(id,prior.currentInputId):undefined;
        if(!key)throw Error('原生输入回执无法确认，未重发可能已执行的任务；已保留所有结果。');
        this.patch(id,r,{type:'identity',id:prior.currentInputId!,nativeId:key});this.flush(id,r);delivered=true;
      }
      if(r.sideEffectSeen&&!delivered)throw Error('已有工具执行但输入身份未确认，没有自动重做');
      const input=delivered?AGY_SEAMLESS_CONTINUE:r.currentInput,previous=this.history.capture(id);
      r.ready=this.activateInitial(id,r,next,previous);await r.ready;
      if(r.stopping||!r.runId||r.uncertain||this.runtimes.get(id)!==r)throw Error('任务状态已经变化，没有重发');
      r.projector=new AgyEventProjector(r.runId,p=>this.patch(id,r,p),prior.currentInputId,delivered);
      // A response in the previous attempt must not suppress a new result-only answer.
      r.counters=undefined;r.sideEffectSeen=false;
      r.failovering=false;r.failoverToken=undefined;r.inputSubmitted=true;r.resultToken=undefined;r.stopProof=undefined;
      r.driver!.send(input);this.phase(id,r,'等待模型响应');this.flush(id,r);
    }catch(e){if(/退出未确认/.test(safeAgyError(e)))r.uncertain=true;if(!r.stopping)this.finish(id,r,'failed',safeAgyError(e));}
    finally{if(r.failoverToken===token){r.failovering=false;r.failoverToken=undefined;}if(!r.runId&&!r.uncertain&&!r.driver?.alive)await this.release(id).catch(()=>{});}
  }
  private onEvent(id:string,r:Runtime,event:any):void {
    if(this.closed||this.runtimes.get(id)!==r)return;r.lastUsed=Date.now();
    if(event.event==='init'){
      if(!this.identify(id,r,event.conversation_id)){this.notice(id,r,'原生会话身份与已保存记录不一致，已请求停止；没有发送第二个任务');r.uncertain=true;r.generation=undefined;void (async()=>{const stopped=await r.driver?.interrupt().catch(()=>({confirmed:false}));if(r.runId)this.finish(id,r,'interrupted','原生会话身份不匹配');if(stopped?.confirmed&&!r.driver?.alive){r.uncertain=false;for(const task of r.view.tasks)if(['running','observed'].includes(task.state))this.patch(id,r,{type:'task',task:{...task,state:'cancelled'}});this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,fullyIdle:true}});await this.release(id).catch(()=>{});}})();return;}
      this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,tools:Array.isArray(event.init?.tools)?event.init.tools.map((x:any)=>typeof x==='string'?x:x.name).filter(Boolean):[],model:event.init?.model||r.view.session.model||undefined,permissionMode:event.init?.permission_mode}});r.initialized=true;if(r.runId&&!r.stopping)this.phase(id,r,'等待模型响应');return;
    }
    if(event.event==='step_update'&&(r.runId||this.background(r))){const step=event.step_update||{};
      const taskDetails={...r.view.metadata.taskDetails};
      for(const child of step.subagent_info?.subagents||[])if(typeof child.conversation_id==='string'){
        r.children.add(child.conversation_id);if(!this.owners.lookup(child.conversation_id))this.owners.record(child.conversation_id,r.accountId||null,'native-subagent-receipt');taskDetails[child.conversation_id]={name:String(child.role||child.type_name||'子代理'),logUri:typeof child.log_uri==='string'?child.log_uri:undefined,workspaces:(Array.isArray(child.workspace_uris)?child.workspace_uris:[]).filter((p:any)=>typeof p==='string').map(nativePath)};
      }
      if(step.subagent_info)this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,taskDetails}});
      const native=this.row(id).native_id;
      if(step.conversation_id&&native&&step.conversation_id!==native&&!r.children.has(step.conversation_id)){this.notice(id,r,'收到未登记子会话事件，已忽略');return;}
      if(step.step_type==='checkpoint'){
        const checkpoint={conversationId:String(step.conversation_id||native||''),index:Number(step.step_index),state:String(step.state||''),at:Date.now(),...(step.usage?{usage:agyUsageDelta(step.usage)}:{})};
        const checkpoints=[...(r.view.metadata.checkpoints||[]).filter(x=>x.conversationId!==checkpoint.conversationId||x.index!==checkpoint.index),checkpoint].slice(-50);
        this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,checkpoints}});
      }
      r.projector.consume(step,native);if(step.tool_name||step.tool_info||step.subagent_info)r.sideEffectSeen=true;
      if(step.step_type==='user_input'&&r.projector.hiddenInput&&r.projector.inputKey===String(step.conversation_id||native)+':'+step.step_index&&!(r.view.metadata.hiddenInputs||[]).includes(r.projector.inputKey))this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,hiddenInputs:[...(r.view.metadata.hiddenInputs||[]),r.projector.inputKey]}});
      this.phase(id,r,step.step_type==='agent_response'?'模型正在输出':step.step_type==='thinking'?'模型正在推理':step.tool_name?'正在执行 '+step.tool_name:'正在处理');return;
    }
    if(event.event==='result'&&r.runId){
      if(r.resultToken||r.failovering)return;const result=event.result||{};
      if(result.conversation_id&&this.row(id).native_id&&result.conversation_id!==this.row(id).native_id)return;
      if(['WAITING','RUNNING'].includes(String(result.status))){this.phase(id,r,'原生任务尚未结束');return;}
      r.resultToken=Symbol('result');
      if(r.driver?.resultScope==='conversation'){void this.verifyTurnResult(id,r,result);return;}
      this.acceptTurnResult(id,r,result);
    }
  }
  /** The native result is a conversation-wide envelope, not a turn receipt.
   * Reuse the existing read-only native adapter; never send a recovery prompt
   * or change account health until the current input window has been checked. */
  private async verifyTurnResult(id:string,r:Runtime,raw:any):Promise<void>{
    const runId=r.runId!,token=r.resultToken,generation=r.generation,inputKey=r.projector.inputKey;
    const valid=()=>!this.closed&&this.runtimes.get(id)===r&&r.runId===runId&&r.resultToken===token&&r.generation===generation&&!r.stopping;
    this.phase(id,r,'正在核对本轮结果…');this.flush(id,r);
    let verifiedFingerprint:string|undefined,verifiedStop:AgyStopProof|undefined,mediaProof:{nativeKey:string;images:number}|undefined;
    let evidence:AgyTurnResultEvidence={decision:'unverified',rawStatus:String(raw.status||'INVALID'),status:raw.status==='SUCCESS'?'SUCCESS':'UNVERIFIED',inputKey};
    try{
      const session=this.row(id);if(!session.native_id)throw Error('没有原生会话身份');
      const owner=this.nativeOwner(id),account=r.accountId||owner,home=account?this.accounts.home(account):homedir();
      const client=await this.history.native({config:this.config,cwd:this.store.workspace(session.workspace_id)!.path,home,nativeId:session.native_id});
      try{const t=await client.read(session.native_id);if(!valid())return;
        verifiedStop=r.stopProof?{...r.stopProof}:undefined;
        evidence=assessAgyTurnResult(raw,t,inputKey,r.projector.hiddenInput?AGY_SEAMLESS_CONTINUE:r.currentInput,verifiedStop);
        const firstFingerprint=agyResultFingerprint(t),stable=await client.read(session.native_id);
        if(agyResultFingerprint(stable)!==firstFingerprint)throw Error('核对期间原生历史或执行证据仍在变化');
        if(isIsolatedAgyError(evidence)&&(JSON.stringify(verifiedStop)!==JSON.stringify(r.stopProof)||r.injections.length||r.toolInjections.length||[...this.pending.values()].some(p=>p.runtime===r)||this.background(r)||r.view.tasks.some(t=>t.state==='running'||t.state==='observed')||r.uncertain||r.denied))throw Error('当前仍有待处理任务、权限拒绝或结束信号已变化，不能判定完成');
        if(r.imageBatch){
          mediaProof=verifyAgyMedia(stable,r.imageBatch);
          if(mediaProof)r.imageBatch.verified=true;
          else if(r.imageBatch.issued||evidence.decision!=='current-error'||!this.quotaError(evidence.error))throw Error('图片未获得原生接收确认，未按纯文本假报完成');
        }
        verifiedFingerprint=firstFingerprint;
      }finally{await client.close();}
    }catch(e){evidence={decision:'unverified',rawStatus:String(raw.status||'INVALID'),status:raw.status==='SUCCESS'&&!r.imageBatch?'SUCCESS':'UNVERIFIED',inputKey,error:'原生结束回执未通过本轮核对：'+safeAgyError(e)+'；已保留回答，没有自动续接'};}
    if(!valid())return;
    // Closing the read-only controller awaits process exit. A user instruction
    // or child hook arriving in that gap must still invalidate normalization.
    if(isIsolatedAgyError(evidence)&&(JSON.stringify(verifiedStop)!==JSON.stringify(r.stopProof)||r.injections.length||r.toolInjections.length||[...this.pending.values()].some(p=>p.runtime===r)||this.background(r)||r.view.tasks.some(t=>t.state==='running'||t.state==='observed')||r.uncertain||r.denied))evidence={...evidence,decision:'unverified',status:'UNVERIFIED',error:'核对结束前又有待处理任务或结束状态变化；已保留回答，没有自动续接'};
    const key=inputKey||this.row(id).native_id+':unknown';
    this.store.exec('INSERT OR IGNORE INTO agy_run_result_receipts VALUES(?,?,?,?,?)',runId,key,r.accountId||null,Date.now(),JSON.stringify({...evidence,proof:{version:'terminal-proof-v1',fingerprint:verifiedFingerprint,stop:verifiedStop,...mediaProof?{attachments:{operation:r.imageBatch?.operation,...mediaProof}}:{}},rawError:raw.error?safeAgyError(raw.error):undefined}));
    const {usage,error,...publicEvidence}=evidence;this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,lastResultEvidence:{runId,...publicEvidence},...(mediaProof?{attachmentDelivery:{runId,operation:r.imageBatch!.operation,state:'native-confirmed',...mediaProof}}:{})}});
    this.acceptTurnResult(id,r,{...raw,status:evidence.status,error:evidence.status==='SUCCESS'?undefined:evidence.error||raw.error},evidence);
  }
  private acceptTurnResult(id:string,r:Runtime,result:any,evidence?:AgyTurnResultEvidence):void {
      const native=this.row(id).native_id;
      if(result.conversation_id&&native&&result.conversation_id!==native)return;
      if(!native&&result.conversation_id)this.identify(id,r,result.conversation_id);
      if(!(result.status==='ERROR'&&this.quotaError(result.error?.message||result.error||result.response)))r.projector.result(result);
      if(Object.hasOwn(result,'structured_output'))this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,structuredOutput:result.structured_output}});
      const delta=evidence?(evidence.usage||{}):agyUsageDelta(result.usage,r.counters);r.counters=agyUsageDelta(result.usage);const usage=r.runUsage=addAgyUsage(r.runUsage,delta);
      this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,usageCumulative:r.counters,nativeDurationCumulative:typeof result.duration_seconds==='number'?result.duration_seconds:undefined}});
      this.store.exec('UPDATE agy_chat_runs SET usage=?,native_status=? WHERE id=?',JSON.stringify(usage),String(result.status||'INVALID'),r.runId);
      if(r.stopping)return;
      const status=String(result.status||'INVALID');
      if(['WAITING','RUNNING'].includes(status)){this.phase(id,r,'原生任务尚未结束');return;}
      if(status==='SUCCESS')this.authentication='verified';
      const failed=status==='ERROR'||status==='INVALID'||status==='UNVERIFIED'||!!r.denied;
      const rawError=result.error?.message||result.error||result.response||'原生任务执行失败';
      if(failed&&!r.denied&&(!evidence||evidence.decision==='current-error')&&this.quotaError(rawError)){void this.failover(id,r,safeAgyError(rawError));return;}
      const error=r.denied|| (failed?safeAgyError(rawError):status==='SUCCESS'?undefined:'原生任务已中断；没有自动重发');
      if(error&&/authentication|unauthenticated/i.test(error))this.authentication='required';
      this.finish(id,r,r.denied?'failed':status==='UNVERIFIED'?'interrupted':failed?'failed':status==='SUCCESS'?'completed':status==='CANCELED'?'cancelled':'interrupted',error);
  }
  finish(id:string,r:Runtime,state:'completed'|'failed'|'cancelled'|'interrupted',error?:string):void {
    const runId=r.runId;if(!runId)return;
    for(const p of [...this.pending.values()])if(p.runtime===r){
      if(state==='completed'&&!r.stopping&&this.background(r)){p.approval={...p.approval,background:true};this.store.exec('UPDATE agy_chat_approvals SET data=? WHERE id=?',JSON.stringify(p.approval),p.approval.id);this.patch(id,r,{type:'approval',approval:p.approval});}
      else p.cancel();
    }
    for(const m of r.view.messages)if(m.runId===runId&&m.live)this.patch(id,r,{type:'done',id:m.id,finishedAt:Date.now(),timeSource:'observed',endState:state==='completed'?'completed':state==='cancelled'?'stopped':'interrupted'});
    this.store.exec('UPDATE agy_chat_runs SET state=?,ended_at=?,error=?,phase=? WHERE id=?',state,Date.now(),error||null,state,runId);
    this.patch(id,r,{type:'run',run:this.run(runId)});this.flush(id,r);r.runId=null;r.lastUsed=Date.now();
    if(r.pendingAccountId!==undefined&&!this.background(r)){const target=r.pendingAccountId;r.pendingAccountId=undefined;this.store.exec('UPDATE agy_chats SET account_id=?,account_mode=?,updated_at=? WHERE id=?',target,target?'manual':'auto',Date.now(),id);this.patch(id,r,{type:'session',session:this.row(id)});this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,pendingAccountSwitch:undefined}});}
    this.store.exec('UPDATE agy_chats SET updated_at=? WHERE id=?',Date.now(),id);this.events.publish(null,null,'agy_sessions_changed',{id},true);if(!this.closing)this.pi.pump();
  }
  assertWorkspace(id:string,concurrent=false):void {
    const session=this.row(id),paths=agySessionPaths(this.store,id);
    // Independent sessions may share a project, but they must never write the
    // same canonical root or descendant history through different workers.
    const members=(native:string)=>new Set([native,...this.store.all<{native_id:string}>('SELECT native_id FROM agy_native_data_mounts WHERE root_id=?',native).map(m=>m.native_id)]);
    if(session.native_id){const own=members(session.native_id);for(const other of this.list()){
      if(other.id===id||!other.native_id||![...members(other.native_id)].some(native=>own.has(native)))continue;
      const r=this.runtimes.get(other.id),meta=this.store.one<{tasks:string}>('SELECT tasks FROM agy_chat_meta WHERE session_id=?',other.id);
      if(this.active(other.id)||r&&(r.driver?.alive||r.preparing||r.uncertain||this.background(r))||this.history.busy.has(other.id)||this.nativeUndo.pending(other.id)||meta&&JSON.parse(meta.tasks).some((t:any)=>['observed','running'].includes(t.state)))throw new HttpError(409,'同一原生历史仍被其他会话占用，请先结束该会话执行器');
    }}
    if(concurrent){if(this.pi.hasWorkspaceMutation(paths))throw new HttpError(409,'工作区正在执行文件或历史操作，请稍后');return;}
    if([...nativeBackgroundPaths(this.store,'agy'),...nativeBackgroundPaths(this.store,'claude')].some(x=>x.session_id!==id&&paths.some(path=>pathsOverlap(path,x.path))))throw new HttpError(409,'同一工作区还有原生后台任务，请先等待或停止');
    if(agyBusyPaths(this.store).some(x=>x.session_id!==id&&paths.some(path=>pathsOverlap(path,x.path))))throw new HttpError(409,'同一工作区已有任务在执行，请先结束后再发送');
    for(const [runs,sessions,active] of [['runs','sessions',"('queued','starting','running','retrying','waiting_for_user','cancelling')"],['claude_chat_runs','claude_chats',states],['agy_chat_runs','agy_chats',states]]){
      if(!this.store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",runs))continue;
      const busy=this.store.all<{path:string;session_id:string}>(`SELECT w.path,r.session_id FROM ${runs} r JOIN ${sessions} s ON s.id=r.session_id JOIN workspaces w ON w.id=s.workspace_id WHERE r.state IN ${active}`);
      if(busy.some(x=>x.session_id!==id&&paths.some(path=>pathsOverlap(path,x.path))))throw new HttpError(409,'同一工作区已有任务在执行，请先结束后再发送');
    }
  }
  private async recoverPendingBeforeSend(id:string):Promise<void>{
    const initial=this.row(id);if(!initial.native_id||!this.sharedHistory.archives.pending(initial.native_id).length)return;
    // Recovery admits no task and precedes shared send admission. Taking the
    // exclusive gate from inside shared admission would deadlock with itself.
    await this.serial('send-admission',()=>this.serial(id,async()=>{
      const session=this.row(id),runtime=this.runtimes.get(id);
      if(!session.native_id||!this.sharedHistory.archives.pending(session.native_id).length)return;
      if(session.archived||this.active(id)||runtime?.uncertain||runtime&&this.background(runtime)||this.history.busy.has(id)||this.nativeUndo.pending(id))throw new HttpError(409,'原生会话尚未确认空闲，已保留归档，没有发送任务');
      this.store.assertWorkspaceMutable(session.workspace_id);this.assertWorkspace(id);
      const path=this.store.workspace(session.workspace_id)!.path,key='agy-route-recovery:'+id;
      if(this.pi.reconfiguring||[...this.pi.locks.values()].some(p=>pathsOverlap(path,p)))throw new HttpError(409,'工作区正在执行文件或历史操作，请稍后恢复续接');
      this.pi.locks.set(key,path);
      try{await this.release(id);await this.sharedHistory.archives.recoverNative(session.native_id);}
      finally{this.pi.locks.delete(key);this.pi.pump();}
    }));
  }
  async send(id:string,b:{operation_id:string;message:string;attachments?:string[]}):Promise<any>{
    const saved=this.duplicate(b.operation_id,id,'send',b);if(saved)return saved;
    await this.recoverPendingBeforeSend(id);
    return this.admission.shared(()=>this.serial(id,async()=>{
    const duplicate=this.duplicate(b.operation_id,id,'send',b);if(duplicate)return duplicate;
    const session=this.row(id);this.nativeUndo.assertMutable(id);this.store.assertWorkspaceMutable(session.workspace_id);
    if(session.archived)throw new HttpError(409,'归档会话只读，请先恢复');
    if(/^\s*\//.test(b.message))throw new HttpError(400,'agy 流模式不接收原生 /命令；请使用模型和权限控件，没有把命令作为普通任务发送');
    if(this.active(id))throw new HttpError(409,'当前任务尚未结束，输入已保留');
    const old=this.runtimes.get(id);
    if(old?.uncertain||old&&this.background(old))throw new HttpError(409,'原生后台任务状态待核对；请先停止此会话执行器');
    this.assertWorkspace(id,true);
    if(this.store.all(`SELECT id FROM agy_chat_runs WHERE state IN ${states}`).length>=this.config.maxActive)throw new HttpError(409,'Antigravity 正在执行的任务较多，请稍后');
    const prepared=this.attachments.prepare(id,b.message,b.attachments),previous=this.history.capture(id);
    const runId=randomUUID(),now=Date.now(),message:ChatMessage={id:b.operation_id,runId,role:'user',at:now,blocks:prepared.blocks,...prepared.rows.length?{nativeInput:prepared.text}:{}};
    // Reserve before ANY await/spawn. Concurrent engines see the starting run.
    this.store.transaction(()=>{this.reserve(b.operation_id,id,'send',b);this.attachments.bind(prepared.rows);this.store.exec('INSERT INTO agy_chat_runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',runId,id,b.operation_id,'starting',now,null,null,now,'正在连接 Antigravity',null,null,null);
      this.store.exec('UPDATE agy_chat_history SET run_id=? WHERE session_id=?',runId,id);this.store.exec('INSERT INTO agy_chat_messages VALUES(?,?,?,?,?)',message.id,id,runId,now,JSON.stringify(message));this.store.exec('UPDATE agy_chats SET title=?,updated_at=? WHERE id=?',session.title==='新对话'?(b.message.trim()||prepared.rows[0]?.name||'附件对话').slice(0,36):session.title,now,id);});
    let r=old;
    try{
      if(r?.driver?.alive&&r.driver.executableChanged?.()){await this.release(id);r=undefined;}
      if(r?.driver?.alive&&this.accounts.list().length){const actual=this.accounts.list().find(a=>a.id===r?.accountId);if(!actual||!accountCanUse(actual,session.model)||session.account_mode==='manual'&&session.account_id!==actual.id){await this.release(id);r=undefined;}}
      if(r?.driver?.alive){r.runUsage={};r.inputSubmitted=false;r.attemptedAccounts=new Set(r.accountId?[r.accountId]:[]);r.runId=runId;r.stopping=false;r.denied=undefined;r.projector=new AgyEventProjector(runId,p=>this.patch(id,r!,p),b.operation_id);this.patch(id,r,{type:'message',message});this.patch(id,r,{type:'run',run:this.run(runId)});}
      else{
        if(r)await this.release(id);
        r={ready:Promise.resolve(),view:this.snapshot(id),runId,projector:null as any,patches:[],lastUsed:now,stopping:false,uncertain:false,children:new Set(),injections:[],toolInjections:[],reviewedArtifacts:new Set(),failoverCount:0,sideEffectSeen:false,currentInput:prepared.text};
        const runtime=r;r.projector=new AgyEventProjector(runId,p=>this.patch(id,runtime,p),b.operation_id);this.runtimes.set(id,runtime);
        const account=this.chooseAccount(session);
        r.ready=this.activateInitial(id,r,account,previous);
      }
      r.imageBatch=this.attachments.batch(b.operation_id,prepared.rows);r.attachmentIds=prepared.rows.map(row=>row.id);
      this.patch(id,r,{type:'session',session:this.row(id)});this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,fullyIdle:undefined,attachmentDelivery:r.imageBatch?{runId,operation:b.operation_id,state:'pending',images:r.imageBatch.files.length}:undefined}});this.flush(id,r);
      const runtime=r;let sent=false;
      const dispatch=(async()=>{
        try{
          await runtime.ready;
          if(runtime.stopping||runtime.uncertain||runtime.runId!==runId||this.runtimes.get(id)!==runtime)throw Error('任务在派发前已经停止，未发送');
          if(runtime.imageBatch){
            if(!runtime.driver?.verifyImageTransport)throw Error('当前原生 CLI 版本尚未验证图片通道，附件已保留，未发送文本降级任务');
            this.phase(id,runtime,'正在核对当前 agy 图片通道兼容…');this.flush(id,runtime);
            await runtime.driver.verifyImageTransport();
            if(runtime.stopping||runtime.uncertain||runtime.runId!==runId||this.runtimes.get(id)!==runtime)throw Error('任务在派发前已经停止，未发送');
          }
          for(const row of prepared.rows)this.attachments.bytes(row);
          runtime.currentInput=prepared.text;runtime.sideEffectSeen=false;runtime.failoverCount=0;runtime.inputSubmitted=true;runtime.resultToken=undefined;runtime.stopProof=undefined;sent=true;runtime.driver!.send(prepared.text);
          if(runtime.runId===runId){this.store.exec("UPDATE agy_chat_runs SET state='running',phase=? WHERE id=?",runtime.initialized?'等待模型响应':'正在启动 Antigravity、校验账号',runId);this.patch(id,runtime,{type:'run',run:this.run(runId)});this.flush(id,runtime);}
        }catch(e){if(!sent)this.markUndelivered(id,b.operation_id);if(!runtime.stopping&&this.runtimes.get(id)===runtime){this.finish(id,runtime,'failed',safeAgyError(e));if(!runtime.uncertain&&!runtime.driver?.alive)await this.release(id).catch(()=>{});}}
      })();
      // A durable starting run is acknowledged promptly; native transfer/init
      // may take seconds. SSE/snapshot carries progress without HTTP retries.
      await Promise.race([dispatch,new Promise<void>(resolve=>{const t=setTimeout(resolve,100);t.unref();})]);
    }catch(e){this.markUndelivered(id,b.operation_id);if(r?.stopping){/* stop owns the terminal state */}else if(r&&this.runtimes.get(id)===r){this.finish(id,r,'failed',safeAgyError(e));if(!r.uncertain&&!r.driver?.alive)await this.release(id).catch(()=>{});}else this.store.exec("UPDATE agy_chat_runs SET state='failed',ended_at=?,error=? WHERE id=?",Date.now(),safeAgyError(e),runId);}
    this.events.publish(null,null,'agy_sessions_changed',{id},true);return this.done(b.operation_id,{run:this.run(runId)});
  }));}
  /** Explicit no-prompt preparation uses exactly the same route activation as
   * send. It is useful for repairing a legacy broken binding without replay. */
  async prepareRoute(id:string,b:{operation_id:string;revision:number}):Promise<any>{return this.serial('send-admission',()=>this.serial(id,async()=>{
    const duplicate=this.duplicate(b.operation_id,id,'route-prepare',b);if(duplicate)return duplicate;
    if(this.nativeUndo.pending(id))throw new HttpError(409,'原生回退结果待核对，请先核对原操作');const session=this.row(id),old=this.runtimes.get(id);this.store.assertWorkspaceMutable(session.workspace_id);
    if(session.revision!==b.revision)throw new HttpError(409,'会话设置已变化，请刷新');
    if(session.archived||this.active(id)||old?.uncertain||old&&this.background(old)||this.history.busy.has(id))throw new HttpError(409,'会话尚未空闲，未切换账号或派发任务');
    this.assertWorkspace(id);const path=this.store.workspace(session.workspace_id)!.path,key='agy-route:'+id;
    if(this.pi.reconfiguring||[...this.pi.locks.values()].some(p=>pathsOverlap(path,p)))throw new HttpError(409,'工作区正在执行其他任务');
    this.pi.locks.set(key,path);let r:Runtime|undefined;
    try{
      const previous=this.history.capture(id);await this.release(id);
      if(session.native_id)await this.sharedHistory.archives.recoverNative(session.native_id);
      this.nativeUndo.assertMutable(id);const account=this.chooseAccount(session);
      this.reserve(b.operation_id,id,'route-prepare',b);
      r={ready:Promise.resolve(),view:this.snapshot(id),runId:null,projector:new AgyEventProjector('',()=>{}),patches:[],lastUsed:Date.now(),stopping:false,uncertain:false,children:new Set(),injections:[],toolInjections:[],reviewedArtifacts:new Set(),failoverCount:0,sideEffectSeen:false};
      this.runtimes.set(id,r);r.ready=this.activateInitial(id,r,account,previous);await r.ready;
      if(r.stopping||r.uncertain)throw Error('原生准备未确认完成；没有发送任务');
      this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,fullyIdle:true}});this.flush(id,r);await this.release(id);
      return this.done(b.operation_id,{prepared:true,taskSubmitted:false,session:this.row(id),oldBranchPreserved:true});
    }catch(e){
      if(r){try{await this.release(id);}catch{r.uncertain=true;}}
      this.store.exec("UPDATE agy_chat_ops SET state=?,result=? WHERE id=? AND state='pending'",r?.uncertain?'uncertain':'failed',JSON.stringify({taskSubmitted:false,error:safeAgyError(e)}),b.operation_id);throw e;
    }finally{this.pi.locks.delete(key);this.pi.pump();}
  }));}
  async switchAccount(id:string,b:{operation_id:string;account_id:string|null}):Promise<any>{return this.serial('account:'+id,async()=>{
    this.nativeUndo.assertMutable(id);if(this.history.busy.has(id))throw new HttpError(409,'正在切换对话历史，账号暂不能切换');
    const prior=this.duplicate(b.operation_id,id,'account',b);if(prior)return prior;const s=this.row(id),r=this.runtimes.get(id);if(b.account_id){const a=this.accounts.get(b.account_id);if(!a.enabled||a.state!=='ready'||a.verificationRequired)throw new HttpError(409,'目标账号尚未通过原生可用性验证');}
    this.reserve(b.operation_id,id,'account',b);if(this.active(id)||r&&this.background(r)){if(!r)throw new HttpError(409,'任务状态待核对，暂未切换账号');r.pendingAccountId=b.account_id;this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,pendingAccountSwitch:b.account_id||'auto'}});this.flush(id,r);return this.done(b.operation_id,{pending:true,account_id:b.account_id});}
    if(r)await this.release(id);this.store.exec('UPDATE agy_chats SET account_id=?,account_mode=?,updated_at=? WHERE id=?',b.account_id,b.account_id?'manual':'auto',Date.now(),id);this.events.publish(null,null,'agy_sessions_changed',{id},true);return this.done(b.operation_id,{pending:false,account_id:b.account_id,session:this.row(id)});
  });}
  async steer(id:string,b:{operation_id:string;message:string}):Promise<any>{return this.serial('steer:'+id,async()=>{
    const prior=this.duplicate(b.operation_id,id,'steer',b);if(prior)return prior;const session=this.row(id),r=this.runtimes.get(id),run=this.active(id);
    if(session.archived)throw new HttpError(409,'归档会话只读，请先恢复');if(!r||!run||r.runId!==run.id||r.stopping||r.uncertain||!r.driver?.alive)throw new HttpError(409,'当前没有可接收反馈的原生任务');
    if([...this.pending.values()].some(p=>p.runtime===r))throw new HttpError(409,'当前正在等待问题或计划确认，请直接在确认卡片中反馈');
    this.reserve(b.operation_id,id,'steer',b);r.injections.push(b.message);const message:ChatMessage={id:b.operation_id,runId:run.id,role:'user',at:Date.now(),blocks:[{type:'text',text:b.message}]};this.store.exec('INSERT INTO agy_chat_messages VALUES(?,?,?,?,?)',message.id,id,run.id,message.at,JSON.stringify(message));this.patch(id,r,{type:'message',message});this.store.exec("UPDATE agy_chat_runs SET phase='已收到你的新指令，等待原生调用边界应用',last_activity=? WHERE id=?",Date.now(),run.id);this.patch(id,r,{type:'run',run:this.run(run.id)});this.flush(id,r);return this.done(b.operation_id,{queued:true,run_id:run.id});
  });}
  async subagent(id:string,b:{operation_id:string;conversation_id:string;action:'message'|'kill';message?:string}):Promise<any>{return this.serial('subagent:'+id,async()=>{
    const prior=this.duplicate(b.operation_id,id,'subagent',b);if(prior)return prior;const r=this.runtimes.get(id),run=this.active(id);this.row(id);
    if(!r||!run||!r.driver?.alive||r.stopping||r.uncertain)throw new HttpError(409,'当前没有可控制的原生任务');if(!r.children.has(b.conversation_id))throw new HttpError(409,'这个子代理不属于当前原生任务');if(b.action==='message'&&!b.message?.trim())throw new HttpError(400,'请输入发给子代理的消息');
    this.reserve(b.operation_id,id,'subagent',b);r.toolInjections.push(b.action==='kill'?{name:'manage_subagents',args:{Action:'kill',ConversationIds:[b.conversation_id]}}:{name:'send_message',args:{Recipient:b.conversation_id,Message:b.message!.trim()}});this.store.exec("UPDATE agy_chat_runs SET phase=?,last_activity=? WHERE id=?",b.action==='kill'?'已请求停止子代理':'已向子代理发送新指令',Date.now(),run.id);this.patch(id,r,{type:'run',run:this.run(run.id)});this.flush(id,r);return this.done(b.operation_id,{queued:true,conversation_id:b.conversation_id,action:b.action});
  });}
  async hook(id:string,r:Runtime,input:AgyHookInput,signal:AbortSignal):Promise<AgyHookDecision>{
    const denied=(reason:string):AgyHookDecision=>input.kind==='PreInvocation'?{fatalError:reason}:{decision:'deny',reason};
    if(this.closed||this.runtimes.get(id)!==r||r.stopping||signal.aborted)return denied('执行已停止');
    const session=this.row(id),allowedPaths=[...agySessionPaths(this.store,id),...Object.values(r.view.metadata.taskDetails||{}).flatMap(t=>t.workspaces)].map(nativePath);
    if(input.workspacePaths?.length&&!input.workspacePaths.some(p=>allowedPaths.includes(nativePath(p))))return denied('原生工作区身份不匹配');
    if(!session.native_id&&!this.identify(id,r,input.conversationId))return denied('原生会话身份无效');
    if(this.row(id).native_id!==input.conversationId&&!r.children.has(input.conversationId))return denied('原生会话不属于当前任务');
    this.hookObserved=true;
    if(input.kind==='PreInvocation')r.stopProof=undefined; // New root/child work invalidates an earlier Stop.
    this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,hookObserved:true,...input.kind==='Stop'&&input.conversationId===this.row(id).native_id?{fullyIdle:input.fullyIdle===true}:{}}});
    if(input.kind==='PostToolUse'&&input.toolCall&&['write_file','edit_file','write_to_file','replace_file_content','multi_replace_file_content'].includes(input.toolCall.name)){
      const args=input.toolCall.args||{},artifact=!!(args as any).IsArtifact||!!(args as any).ArtifactMetadata;
      if(artifact){const path=String((args as any).Path||(args as any).TargetFile||''),content=typeof (args as any).Content==='string'?(args as any).Content:typeof (args as any).Replacement==='string'?(args as any).Replacement:typeof (args as any).CodeContent==='string'?(args as any).CodeContent:typeof (args as any).ReplacementContent==='string'?(args as any).ReplacementContent:undefined;const artifacts=[...(r.view.metadata.artifacts||[]).filter(a=>a.path!==path),{path,kind:String((args as any).ArtifactMetadata?.type||(args as any).ArtifactMetadata?.kind||(args as any).ArtifactMetadata?.Summary||'artifact'),...(content?{content:content.slice(0,64000)}:{}),at:Date.now()}].slice(-20);this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,artifacts}});this.flush(id,r);}
      return {};
    }
    if(input.kind==='Stop'&&input.conversationId===this.row(id).native_id){
      r.stopProof={inputKey:r.projector.inputKey,lastRootKey:r.projector.lastRootKey,fullyIdle:input.fullyIdle===true,terminationReason:input.terminationReason};
      const artifact=r.view.metadata.artifacts?.at(-1),planMode=session.launch?.mode==='plan';
      if(planMode&&input.fullyIdle===true&&artifact&&r.runId&&!r.reviewedArtifacts.has(artifact.path)){
        const key=hash([id,r.runId,'plan-review',artifact.path,String(artifact.at)].join(':'));const old=this.pending.get(key);if(old)return old.promise;r.reviewedArtifacts.add(artifact.path);
        const approval:AgyApproval={id:key,session_id:id,run_id:r.runId,conversation_id:input.conversationId,tool:'artifact_review',kind:'plan',input:{path:artifact.path,plan:artifact.content||'',kind:artifact.kind||'artifact'},at:Date.now(),expires_at:Date.now()+300000,state:'pending'};
        this.store.exec('INSERT INTO agy_chat_approvals VALUES(?,?,?,?,?)',key,id,r.runId,'pending',JSON.stringify(approval));this.store.exec("UPDATE agy_chat_runs SET state='waiting',phase='等待计划审阅' WHERE id=?",r.runId);this.patch(id,r,{type:'approval',approval});this.patch(id,r,{type:'run',run:this.run(r.runId)});this.flush(id,r);
        let resolve!:(d:AgyHookDecision)=>void;const promise=new Promise<AgyHookDecision>(done=>{resolve=done;});const timer=setTimeout(()=>cancel(),300000);timer.unref();const cancel=()=>{if(!this.pending.has(key))return;this.pending.delete(key);clearTimeout(timer);signal.removeEventListener('abort',cancel);approval.state='cancelled';this.store.exec("UPDATE agy_chat_approvals SET state='cancelled',data=? WHERE id=?",JSON.stringify(approval),key);this.patch(id,r,{type:'approval',approval:{...approval}});resolve({});};this.pending.set(key,{approval,runtime:r,promise,resolve:d=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);resolve(d);},cancel});signal.addEventListener('abort',cancel,{once:true});return promise;
      }
      if(input.fullyIdle===true){for(const t of r.view.tasks)if(['observed','running'].includes(t.state))this.patch(id,r,{type:'task',task:{...t,state:'completed'}});}
      else if(input.fullyIdle===false&&!r.view.tasks.some(t=>['observed','running'].includes(t.state)))this.patch(id,r,{type:'task',task:{id:'native-background:'+input.conversationId,description:'原生后台任务',state:'running',summary:'前台已结束，等待原生执行器确认全部空闲'}});
      if(input.fullyIdle===true&&!r.runId&&r.pendingAccountId!==undefined){const target=r.pendingAccountId;r.pendingAccountId=undefined;this.store.exec('UPDATE agy_chats SET account_id=?,account_mode=?,updated_at=? WHERE id=?',target,target?'manual':'auto',Date.now(),id);this.patch(id,r,{type:'session',session:this.row(id)});this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,pendingAccountSwitch:undefined}});}
      this.flush(id,r);if(input.fullyIdle===true&&!this.closing)this.pi.pump();
    }
    if(r.children.has(input.conversationId)&&(input.kind==='PreInvocation'||input.kind==='Stop'&&input.fullyIdle===true)){
      const prior=r.view.tasks.find(t=>t.id===input.conversationId);
      this.patch(id,r,{type:'task',task:{...prior,id:input.conversationId,description:prior?.description||'子代理',state:input.kind==='PreInvocation'?'running':'completed'}});this.flush(id,r);
    }
    if(input.kind==='PreInvocation'&&input.conversationId===session.native_id&&r.runId&&r.imageBatch&&!r.imageBatch.verified&&!r.imageBatch.issued){
      const expected=r.projector.hiddenInput?AGY_SEAMLESS_CONTINUE:r.currentInput;
      if(input.lastUserInput!==undefined&&input.lastUserInput!==expected)return {fatalError:'图片与本轮原生输入不匹配，未派发'};
      try{const step=this.attachments.injection(id,r.imageBatch);r.imageBatch.issued=true;return {injectSteps:[step]};}catch(e){return {fatalError:safeAgyError(e)};}
    }
    if((input.kind==='PreInvocation'||input.kind==='PostInvocation')&&input.conversationId===this.row(id).native_id&&(r.injections.length||r.toolInjections.length)){
      r.stopProof=undefined; // Injected work invalidates a preceding terminal Stop.
      const steps=[...r.toolInjections.splice(0).map(toolCall=>({toolCall})),...r.injections.splice(0).map(userMessage=>({userMessage}))];return {injectSteps:steps,...(input.kind==='PostInvocation'?{terminationBehavior:'force_continue' as const}:{})};
    }
    if(input.kind!=='PreToolUse')return {};
    const isQuestion=input.toolCall?.name==='ask_question';
    if(session.permission_mode!=='confirm'&&!isQuestion)return {decision:'allow'};
    const approvalRunId=r.runId||(this.background(r)?r.view.run?.id:null);
    if(!approvalRunId||!input.toolCall||!Number.isSafeInteger(input.stepIdx))return denied('当前没有可确认的工具调用');
    const key=hash([id,approvalRunId,input.conversationId,input.stepIdx,input.toolCall.name,JSON.stringify(input.toolCall.args||{})].join(':'));
    const pending=this.pending.get(key);if(pending)return pending.promise;
    if(this.store.one('SELECT id FROM agy_chat_approvals WHERE id=?',key))return denied('本次确认已处理，不会重复放行');
    const approval:AgyApproval={id:key,session_id:id,run_id:approvalRunId,background:!r.runId,conversation_id:input.conversationId,tool:input.toolCall.name,input:input.toolCall.args||{},kind:isQuestion?'question':'tool',at:Date.now(),expires_at:Date.now()+300000,state:'pending'};
    this.store.exec('INSERT INTO agy_chat_approvals VALUES(?,?,?,?,?)',key,id,approvalRunId,'pending',JSON.stringify(approval));
    if(r.runId){this.store.exec("UPDATE agy_chat_runs SET state='waiting',phase='等待手机确认' WHERE id=?",r.runId);this.patch(id,r,{type:'run',run:this.run(r.runId)});}
    this.patch(id,r,{type:'approval',approval});this.flush(id,r);
    let resolve!:(d:AgyHookDecision)=>void;const promise=new Promise<AgyHookDecision>(r=>{resolve=r;});
    const timer=setTimeout(()=>cancel(),300000);timer.unref();
    const cancel=()=>{if(!this.pending.has(key))return;this.pending.delete(key);clearTimeout(timer);signal.removeEventListener('abort',cancel);approval.state='cancelled';this.store.exec("UPDATE agy_chat_approvals SET state='cancelled',data=? WHERE id=?",JSON.stringify(approval),key);this.patch(id,r,{type:'approval',approval:{...approval}});resolve(denied('确认取消或超时，未允许执行'));};
    this.pending.set(key,{approval,runtime:r,promise,resolve:d=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);resolve(d);},cancel});signal.addEventListener('abort',cancel,{once:true});return promise;
  }
  async answer(id:string,b:{operation_id:string;request_id:string;allow:boolean;answers?:Record<string,string|string[]>;message?:string}):Promise<any>{return this.serial('answer:'+id,async()=>{
    const prior=this.duplicate(b.operation_id,id,'answer',b);if(prior)return prior;
    const p=this.pending.get(b.request_id),r=this.runtimes.get(id);
    if(!p||p.runtime!==r||p.approval.run_id!==(r?.runId||r?.view.run?.id)||p.approval.expires_at<=Date.now())throw new HttpError(409,'这项确认已处理或过期');
    if(p.approval.kind==='question'&&b.allow){const questions=Array.isArray((p.approval.input as any).questions)?(p.approval.input as any).questions:[];for(const q of questions){const text=String(q.question||'');const value=b.answers?.[text];if(value===undefined||Array.isArray(value)&&!value.length||typeof value==='string'&&!value.trim())throw new HttpError(400,'请回答全部问题后再提交');}}
    this.reserve(b.operation_id,id,'answer',b);p.approval={...p.approval,state:'answered',allow:b.allow,...b.answers?{answers:b.answers}:{},...b.message?{message:b.message}:{}};this.pending.delete(b.request_id);
    this.store.exec("UPDATE agy_chat_approvals SET state='answered',data=? WHERE id=?",JSON.stringify(p.approval),b.request_id);this.patch(id,r!,{type:'approval',approval:p.approval});
    if(r?.runId){if(![...this.pending.values()].some(p=>p.runtime===r))this.store.exec("UPDATE agy_chat_runs SET state='running',phase='继续执行' WHERE id=?",r.runId);this.patch(id,r,{type:'run',run:this.run(r.runId)});}
    if(p.approval.kind==='question'&&b.allow){const answerText=Object.entries(b.answers||{}).map(([question,value])=>question+'：'+(Array.isArray(value)?value.join('、'):value)).join('\n');r!.injections.push('这是我刚才对交互问题的回答：\n'+answerText+(b.message?'\n补充：'+b.message:''));p.resolve({decision:'deny',reason:'问题已由远程界面收集答案；答案会通过官方 PreInvocation/PostInvocation userMessage 注入当前 trajectory。'});}
    else if(p.approval.kind==='plan'){if(b.allow||b.message?.trim())p.resolve({decision:'continue',reason:b.allow?(b.message?.trim()||'用户已审阅并批准当前计划，请按该计划继续执行。'):'用户审阅计划后要求修改：'+b.message!.trim()});else p.resolve({});}
    else p.resolve({decision:b.allow?'allow':'deny',reason:b.allow?'用户允许本次工具操作':b.message||'用户拒绝本次工具操作'});
    this.flush(id,r!);return this.done(b.operation_id,{answered:true});
  });}
  async stop(id:string,operation:string):Promise<any>{return this.serial('stop:'+id,async()=>{
    const prior=this.duplicate(operation,id,'stop',{});if(prior)return prior;this.row(id);const r=this.runtimes.get(id);
    if(!r||!r.runId&&!r.driver?.alive)throw new HttpError(409,'当前没有运行中的执行器');
    this.reserve(operation,id,'stop',{});r.stopping=true;
    for(const p of [...this.pending.values()])if(p.runtime===r)p.cancel();
    if(r.runId){this.store.exec("UPDATE agy_chat_runs SET state='stopping',phase='正在停止原生执行器' WHERE id=?",r.runId);this.patch(id,r,{type:'run',run:this.run(r.runId)});this.flush(id,r);}
    const interrupting=r.driver?.interrupt().catch(()=>({confirmed:false}));
    await r.ready.catch(()=>{});
    const result=interrupting?await interrupting:r.driver?await r.driver.interrupt().catch(()=>({confirmed:false})):{confirmed:!r.uncertain};
    if(!result?.confirmed){r.uncertain=true;this.notice(id,r,'停止尚未确认；已禁止发送下一轮任务，请核对执行器状态');this.flush(id,r);throw new HttpError(409,'停止尚未确认，没有把它标记为已停止');}
    for(const task of r.view.tasks)if(['observed','running'].includes(task.state))this.patch(id,r,{type:'task',task:{...task,state:'cancelled'}});
    this.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,fullyIdle:true}});
    if(r.runId)this.finish(id,r,'cancelled','当前 agy 进程组已停止；已经执行的文件或外部操作不会回滚。');
    this.flush(id,r);await this.release(id);if(!this.closing)this.pi.pump();return this.done(operation,{stopped:true,projectChangesPreserved:true});
  });}
  async update(id:string,b:{revision:number;title?:string;archived?:boolean;model?:string;effort?:AgySession['effort'];permission_mode?:AgySession['permission_mode'];bypass_confirmed?:boolean;launch?:AgyLaunchOptions}):Promise<AgySession>{return this.serial('send-admission',()=>this.serial(id,async()=>{
    this.nativeUndo.assertMutable(id);const s=this.row(id);this.store.assertWorkspaceMutable(s.workspace_id);if(s.revision!==b.revision)throw new HttpError(409,'会话设置已变化，请刷新');
    const settings=b.model!==undefined||b.effort!==undefined||b.permission_mode!==undefined||b.launch!==undefined;
    let launch:AgyLaunchOptions|undefined;
    if(b.launch){launch=agyLaunchSchema.parse(b.launch);const cwd=this.store.workspace(s.workspace_id)!.path;
      launch.directories=[...new Set(launch.directories.map(path=>{let result:string;try{result=realpathSync(resolve(cwd,path));if(!statSync(result).isDirectory())throw Error();}catch{throw new HttpError(400,'附加目录不存在或不可读：'+path);}return result;}))];
      if(s.native_id&&launch.agent!==(s.launch?.agent||''))throw new HttpError(409,'切换原生 Agent 涉及会话分支，请先新建会话再选择 Agent；原会话未改变');
    }
    const beforeControl=this.runtimes.get(id);if(settings&&(this.active(id)||beforeControl?.uncertain||beforeControl&&this.background(beforeControl)))throw new HttpError(409,'任务尚未结束，设置未改变');
    let savedEffort=b.effort??(b.model!==undefined&&b.model!==s.model?'auto':s.effort);
    let savedModel=b.model??s.model;const selectedModel=savedModel;
    if(b.effort&&b.effort!=='auto'&&selectedModel&&this.accounts.models().some(m=>m.value===selectedModel)){
      const bound=s.account_id?this.accounts.list().find(a=>a.id===s.account_id):undefined;const a=s.account_mode==='manual'?bound:bound&&accountCanUse(bound,selectedModel)?bound:this.accounts.choose(selectedModel);
      if(!a||!accountCanUse(a,selectedModel))throw new HttpError(409,'当前没有可用于此型号的账号');
      const c=await this.driverModelControl(selectedModel,this.accounts.home(a.id));if(!c.adjustable||!c.available.includes(b.effort))throw new HttpError(400,c.adjustable?'此型号仅支持 '+c.available.join(' / ')+'，设置未改变。':'此型号不支持独立推理档位，请使用“随模型设置”。');
      if(c.current!==b.effort){savedModel=await this.modelControls.resolve(agyExecutable(this.config)!,selectedModel,b.effort,this.accounts.home(a.id));const target=s.account_mode==='manual'?a:this.accounts.choose(savedModel);if(!target||!accountCanUse(target,savedModel))throw new HttpError(409,'该强度对应型号当前没有可用账号，设置未改变。');}
    }
    const r=this.runtimes.get(id);if((settings||b.archived!==undefined)&&(this.active(id)||r?.uncertain||r&&this.background(r)))throw new HttpError(409,'任务尚未结束，设置未改变');
    if(b.permission_mode==='bypass'&&s.permission_mode!=='bypass'&&!b.bypass_confirmed)throw new HttpError(400,'请明确确认本会话允许自动执行工具');
    if(settings||b.archived)await this.release(id);
    const current=this.row(id);if(current.revision!==s.revision||current.account_id!==s.account_id||current.account_mode!==s.account_mode)throw new HttpError(409,'会话设置或账号已变化，请重新选择');
    this.store.transaction(()=>{if(launch)this.store.exec('INSERT INTO agy_chat_settings VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET data=excluded.data',id,JSON.stringify(launch));
      this.store.exec('UPDATE agy_chats SET title=?,archived=?,model=?,effort=?,permission_mode=?,revision=revision+1,updated_at=? WHERE id=?',b.title??s.title,b.archived===undefined?s.archived:Number(b.archived),savedModel,savedEffort,b.permission_mode??s.permission_mode,Date.now(),id);
    });
    const updated=this.row(id);if(r&&this.runtimes.get(id)===r)this.patch(id,r,{type:'session',session:updated});this.events.publish(null,null,'agy_sessions_changed',{id},true);return updated;
  }));}
  async release(id:string):Promise<void>{const r=this.runtimes.get(id);if(!r)return;this.flush(id,r);for(const p of [...this.pending.values()])if(p.runtime===r)p.cancel();
    await r.driver?.close();if(r.driver?.alive){r.uncertain=true;throw Error('agy 执行器退出未确认');}if(this.runtimes.get(id)===r)this.runtimes.delete(id);
  }
  preview(id:string){const s=this.row(id),r=this.runtimes.get(id),run=this.store.one<AgyRun>('SELECT * FROM agy_chat_runs WHERE session_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1',id);
    const reason=this.nativeUndo.pending(id)||this.history.busy.has(id)||this.active(id)||r?.uncertain||r&&this.background(r)?'Antigravity 任务或后台执行器尚未结束，请先停止':undefined;
    const runCount=Number(this.store.one<any>('SELECT count(*) n FROM agy_chat_runs WHERE session_id=?',id)?.n||0);
    return {id,revision:hash(JSON.stringify([s,run,runCount])),canDelete:!reason,reason,runCount,attachmentCount:this.attachments.count(id),nativeHistoryPreserved:true,projectFilesPreserved:true,cleanupFiles:0,cleanupBytes:0,preservedFiles:(s.native_id?1:0)+this.attachments.count(id)};
  }
  retire(id:string,operation:string,digest:string){const s=this.row(id),receipt={id,deleted:true,duplicate:false,nativeHistoryPreserved:true,projectFilesPreserved:true,cleanup:cleanup((s.native_id?1:0)+this.attachments.count(id))};
    for(const op of this.store.all<{id:string}>('SELECT id FROM agy_chat_ops WHERE session_id=?',id))this.store.exec('INSERT OR IGNORE INTO retired_operations VALUES(?)',op.id);
    for(const op of this.store.all<{id:string}>('SELECT id FROM agy_control_ops WHERE session_id=?',id))this.store.exec('INSERT OR IGNORE INTO retired_operations VALUES(?)',op.id);
    this.store.exec('DELETE FROM agy_run_result_receipts WHERE run_id IN (SELECT id FROM agy_chat_runs WHERE session_id=?)',id);
    for(const table of ['agy_native_lineage','agy_chat_history','agy_chat_versions','agy_chat_settings','agy_control_ops','agy_chat_approvals','agy_chat_messages','agy_chat_meta','agy_chat_runs','agy_chat_ops'])this.store.exec(`DELETE FROM ${table} WHERE session_id=?`,id);
    this.store.exec("DELETE FROM events WHERE session_id=? AND type='agy_chat'",id);this.store.exec('DELETE FROM agy_chats WHERE id=?',id);
    this.store.exec('INSERT INTO deleted_agy_chats VALUES(?,?,?,?,?)',id,operation,digest,Date.now(),JSON.stringify(receipt));return receipt;
  }
  receipt(id:string){const r=this.store.one<{receipt:string}>('SELECT receipt FROM deleted_agy_chats WHERE id=?',id);if(!r)throw new HttpError(404,'删除记录不存在');return JSON.parse(r.receipt);}
  async remove(id:string,b:{operation_id:string;expected_revision:string;confirmed:true}):Promise<any>{return this.serial('send-admission',()=>this.serial(id,async()=>{
    const digest=hash(JSON.stringify(b)),old=this.store.one<any>('SELECT * FROM deleted_agy_chats WHERE id=? OR operation_id=?',id,b.operation_id);
    if(old){if(old.id!==id||old.operation_id===b.operation_id&&old.digest!==digest)throw new HttpError(409,'删除操作编号冲突');return {...this.receipt(id),duplicate:true};}
    this.store.assertWorkspaceMutable(this.row(id).workspace_id);const p=this.preview(id);if(!p.canDelete)throw new HttpError(409,p.reason!);if(p.revision!==b.expected_revision)throw new HttpError(409,'会话已变化，请重新核对');
    await this.release(id);if(this.preview(id).revision!==p.revision)throw new HttpError(409,'关闭执行器期间历史有更新，请重新核对');
    this.events.flush();const receipt=this.store.transaction(()=>this.retire(id,b.operation_id,digest));this.events.publish(null,null,'agy_session_deleted',{id},true);this.events.publish(null,null,'agy_sessions_changed',{id},true);return receipt;
  }));}
  async close():Promise<void>{this.closing=true;clearInterval(this.timer);await this.modelControls.close();await this.nativeUndo.close();await this.history.close();await this.accounts.close();for(const [id,r] of [...this.runtimes]){r.stopping=true;for(const p of [...this.pending.values()])if(p.runtime===r)p.cancel();if(r.preparing)void r.driver?.interrupt().catch(()=>{});await r.ready.catch(()=>{});await r.driver?.close().catch(()=>{});if(r.runId)this.finish(id,r,'interrupted','宿主停止，没有自动重发任务');this.flush(id,r);}this.runtimes.clear();this.closed=true;}
}
