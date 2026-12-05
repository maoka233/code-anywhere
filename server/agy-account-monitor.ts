import {extractAccountVerificationUrl,verificationCacheMs,type AccountVerificationAction} from '../shared/agy-verification.js';
import {networkEnvironment} from './network.js';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';import {join} from 'node:path';
import {hasOnlyCdeCredential,credentialStoreMismatch} from './agy-auth-layout.js';
import {nativeAccountEmail,readNativeAccountIdentity,applyAccountEmail,applyAccountTier,formatCodeAssistTier} from './agy-account-identity.js';
import type {Config} from './config.js';
import type {Store} from './store.js';
import {agyExecutable,safeAgyError} from './agy-driver.js';
import {HttpError} from './manager.js';
import {parseAccountModels,classifyAccountFailure,summarizeAccountFailure,nextAccountCheck,quotaApplies,type AccountModel,type AccountFailure,type AgyQuota} from '../shared/agy-accounts.js';

export interface AccountObservation {
  models?:AccountModel[];modelsUpdatedAt?:number;lastCheckedAt?:number;lastSuccessAt?:number;tierCheckedAt?:number;
  nextRefreshAt?:number;failureKind?:AccountFailure;attempt?:number;blockedBy?:AccountFailure;
}
export interface AccountReadResult {stdout:string;stderr:string;code:number|null;interrupted?:boolean;email?:string;tier?:string;failure?:AccountFailure;}
export type AccountReader=(id:string,kind:'models'|'quota',signal:AbortSignal)=>Promise<AccountReadResult>;
const safe=(value:unknown)=>safeAgyError(value).replace(/https?:\/\/[^\s"']+/g,'[URL]').replace(/\b(?:ya29\.[\w.-]+|1\/\/[\w.-]+)/g,'[已隐藏]').slice(0,1500);

/** Parse the native, zero-turn /quota envelope, keeping each bucket's parent
 * model group. A failed or unknown payload must NEVER erase the last snapshot. */
export function parseAccountQuota(output:string):AgyQuota[]{
  let data:any;try{data=JSON.parse(output);}catch{throw Error('无法解析原生只读额度查询');}
  if(Number(data.num_turns||0)>0||Object.values(data.usage||{}).some(v=>typeof v==='number'&&v>0))throw Error('原生查询出现生成轮次，停止自动检查');
  if(data.status&&data.status!=='SUCCESS')throw Error(String(data.error?.message||data.error||'原生额度查询失败'));
  const payload=data.command?.data||data.data||data,groups=payload.groups;
  if(data.command?.name&&!['usage','quota'].includes(data.command.name))throw Error('原生只读额度命令不匹配');
  const result:AgyQuota[]=[];
  const add=(model:unknown,b:any)=>{const remaining=b.remaining_fraction??b.remainingFraction,raw=b.reset_time??b.resetTime;
    if(typeof model!=='string'||!model||typeof remaining!=='number'||!Number.isFinite(remaining)||remaining<0||remaining>1)return;
    const resetAt=typeof raw==='number'?(raw<1e12?raw*1000:raw):typeof raw==='string'?Date.parse(raw):undefined;
    result.push({model,remaining,...(typeof b.window==='string'?{window:b.window}:{}),...(resetAt&&Number.isFinite(resetAt)?{resetAt}:{})});
  };
  if(Array.isArray(groups)){for(const g of groups)for(const b of Array.isArray(g.buckets)?g.buckets:[])add(g.name,b);}
  else if(Array.isArray(payload.models)){for(const m of payload.models)add(m.model||m.modelId||m.model_id||m.name,m);}
  else throw Error('原生只读额度结构未识别；保留上次快照');
  if(!result.length&&((groups?.length||payload.models?.length)>0))throw Error('原生额度没有可识别的数值；保留上次快照');
  return [...new Map(result.map(q=>[q.model+':'+(q.window||''),q])).values()];
}

export function parseQuotaTier(output:string):string|undefined{
  try{const data=JSON.parse(output),payload=data?.command?.data||data?.data||data;
    return formatCodeAssistTier(payload?.paidTier??payload?.paid_tier??payload?.tier??payload?.userTier??payload?.user_tier??payload?.plan,payload?.currentTier??payload?.current_tier);
  }catch{return;}
}

/** Only invokes two read-only native commands; no prompt/agent/credential parser. */
export function nativeAccountReader(config:Config,home:(id:string)=>string,environment:(id:string)=>NodeJS.ProcessEnv,needsIdentity:(id:string)=>boolean=()=>true):AccountReader{
  return (id,kind,signal)=>new Promise((resolve,reject)=>{
    const executable=agyExecutable(config);if(!executable){reject(Error('官方 agy 未安装'));return;}
    if(signal.aborted){reject(Error('检查已取消'));return;}
    const env=networkEnvironment(environment(id));
    for(const key of ['AGY_CLI_CDE_AUTH_ACTION','GEMINI_API_KEY','GOOGLE_API_KEY','GOOGLE_APPLICATION_CREDENTIALS','JETSKI_OAUTH_TOKEN','AGY_ADC_AUTH'])delete env[key];
    const identityDir=kind==='quota'&&needsIdentity(id)?mkdtempSync(join(config.dataDir,'agy-identity-')):undefined,log=identityDir?join(identityDir,'native.log'):undefined;
    const diagnoseStore=kind==='models'&&hasOnlyCdeCredential(home(id));if(diagnoseStore)env.AGY_CLI_CDE_AUTH_ACTION='check';
    const args=diagnoseStore?[]:kind==='models'?['models']:['-p','/quota','--output-format','json',...(log?['-v=2','--log-file',log]:[])];
    const child=spawn(executable,args,{cwd:home(id),env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
    let stdout='',stderr='',interrupted=false,done=false,killTimer:ReturnType<typeof setTimeout>|undefined;
    const kill=(s:NodeJS.Signals)=>{try{if(child.pid&&process.platform!=='win32')process.kill(-child.pid,s);else child.kill(s);}catch{}};
    const stop=()=>{if(done||interrupted)return;interrupted=true;kill('SIGTERM');killTimer=setTimeout(()=>kill('SIGKILL'),800);killTimer.unref();};
    const timer=setTimeout(stop,30000);timer.unref();signal.addEventListener('abort',stop,{once:true});
    const clean=()=>{done=true;clearTimeout(timer);clearTimeout(killTimer);signal.removeEventListener('abort',stop);if(identityDir)try{rmSync(identityDir,{recursive:true,force:true});}catch{}};
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',s=>{stdout+=s;if(stdout.length>512000){stdout=stdout.slice(0,512000);stop();}});
    child.stderr.on('data',s=>{stderr=(stderr+s).slice(-12000);});
    child.on('error',e=>{clean();reject(e);});child.on('close',code=>{const identity=code===0&&!interrupted&&log?readNativeAccountIdentity(log):{};clean();if(diagnoseStore&&code===0&&!interrupted){resolve({stdout:'',stderr:credentialStoreMismatch,code:1,failure:'setup',email:nativeAccountEmail(stdout)});return;}resolve({stdout,stderr,code,interrupted,...(identity.email?{email:identity.email}:{}),...(identity.tier?{tier:identity.tier}:{})});});
  });
}

export class AgyAccountMonitor {
  private timer?:ReturnType<typeof setInterval>;private initial?:ReturnType<typeof setTimeout>;
  private closed=false;private runningTick=false;private queue:Promise<unknown>=Promise.resolve();
  private verificationLinks=new Map<string,AccountVerificationAction>();
  verificationAction(id:string):AccountVerificationAction|undefined {const v=this.verificationLinks.get(id);if(v&&v.availableUntil>this.now())return {...v};this.verificationLinks.delete(id);return;}
  private inflight=new Map<string,Promise<void>>();private aborts=new Map<string,AbortController>();
  readonly reader:AccountReader;
  onChanged:(id:string)=>void=()=>{};isBusy:(id:string)=>boolean=()=>false;
  constructor(readonly config:Config,readonly store:Store,home:(id:string)=>string,environment:(id:string)=>NodeJS.ProcessEnv,reader?:AccountReader,readonly now:()=>number=Date.now){
    this.reader=reader||nativeAccountReader(config,home,environment);
    store.db.exec('CREATE TABLE IF NOT EXISTS agy_account_observations(account_id TEXT PRIMARY KEY,data TEXT NOT NULL)');
  }
  observation(id:string):AccountObservation{const row=this.store.one<{data:string}>('SELECT data FROM agy_account_observations WHERE account_id=?',id);try{return row?JSON.parse(row.data):{};}catch{return {};}}
  refreshing(id:string){return this.inflight.has(id);}
  private save(id:string,value:AccountObservation){this.store.exec('INSERT INTO agy_account_observations VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET data=excluded.data',id,JSON.stringify(value));}
  private row(id:string){const row=this.store.one<any>('SELECT id,tier,state,enabled,data,updated_at FROM agy_accounts WHERE id=?',id);if(!row)throw new HttpError(404,'Antigravity 账号不存在');return row;}
  nextCheck(id:string):number|undefined{
    const a=this.row(id);if(a.state==='login_pending')return;
    const observation=this.observation(id);if(observation.failureKind==='protocol')return;
    let error='';try{error=JSON.parse(a.data||'{}').error||'';}catch{}
    // Re-observe old redacted challenge errors once on upgrade, without replaying auth.
    if(observation.failureKind==='restricted'&&classifyAccountFailure(error)==='verification')return this.now();
    // Older releases prematurely labelled saved OAuth accounts ready. Diagnose
    // once now instead of inheriting a long network backoff for an unverified login.
    let savedOnly=false;try{savedOnly=!!JSON.parse(a.data||'{}').oauthCredentialSaved&&!observation.lastSuccessAt;}catch{}
    if(a.state==='ready'&&savedOnly)return this.now();
    // Backfill tier once on upgrade for ready accounts that predate native tier extraction.
    if(a.state==='ready'&&a.enabled&&!a.tier&&!observation.tierCheckedAt&&!observation.failureKind)return this.now();
    if(observation.nextRefreshAt){
      // A re-enabled healthy account must not inherit the disabled six-hour cadence.
      if(a.enabled&&a.state==='ready'&&!observation.failureKind&&observation.lastSuccessAt)return Math.min(observation.nextRefreshAt,observation.lastSuccessAt+300000);
      return observation.nextRefreshAt;
    }
    if((a.state==='ready'||a.state==='verifying')&&a.enabled)return this.now();
    // Imported errors are rechecked slowly. Never change the owner's enabled flag.
    return nextAccountCheck(a.updated_at||this.now(),error?classifyAccountFailure(error):undefined,1,[],!!a.enabled);
  }
  start(){if(this.timer||this.closed)return;this.timer=setInterval(()=>void this.tick().catch(()=>{}),15000);this.timer.unref();this.initial=setTimeout(()=>void this.tick().catch(()=>{}),2000);this.initial.unref();}
  async tick(){if(this.closed||this.runningTick)return;this.runningTick=true;try{
    const due=this.store.all<{id:string;enabled:number;state:string}>('SELECT id,enabled,state FROM agy_accounts ORDER BY enabled DESC,priority,id');
    for(const a of due){if(this.closed)break;if(a.state==='login_pending'||this.isBusy(a.id))continue;
      try{if((this.nextCheck(a.id)??Infinity)>this.now())continue;await this.refresh(a.id);}catch{/* Accounts may be removed while a previous read is finishing. */}
    }
  }finally{this.runningTick=false;}}
  refresh(id:string):Promise<void>{
    this.row(id);const prior=this.inflight.get(id);if(prior)return prior;
    if(this.closed)return Promise.reject(Error('账号状态检查已关闭'));
    if(this.isBusy(id))return Promise.reject(new HttpError(409,'该账号正在执行任务，稍后自动检查；不会打断任务'));
    const operation=this.queue.catch(()=>{}).then(async()=>{if(!this.closed)await this.perform(id);});
    const result=operation.finally(()=>{this.inflight.delete(id);this.onChanged(id);});this.queue=result;this.inflight.set(id,result);this.onChanged(id);return result;
  }
  private async perform(id:string){
    if(this.closed||this.isBusy(id))return;
    let a:any;try{a=this.row(id);}catch{return;}
    if(a.state==='login_pending')throw new HttpError(409,'请先完成登录');
    const controller=new AbortController();this.aborts.set(id,controller);const started=this.now(),prior=this.observation(id),next={...prior,lastCheckedAt:started};
    let observedEmail:string|undefined,observedTier:string|undefined,observedFailure:AccountFailure|undefined,observedVerificationUrl:string|undefined;
    const checked=async(kind:'models'|'quota')=>{const r=await this.reader(id,kind,controller.signal);
      if(r.email)observedEmail=r.email;if(r.tier)observedTier=r.tier;if(r.failure)observedFailure=r.failure;
      if(r.interrupted)throw Error('原生只读查询超时，稍后重试');
      let failedEnvelope=false;try{const b=JSON.parse(r.stdout);failedEnvelope=kind==='quota'&&!!b.status&&b.status!=='SUCCESS';}catch{}
      if(r.code!==0||failedEnvelope){observedVerificationUrl=extractAccountVerificationUrl(r.stdout,r.stderr);let error=r.stderr;try{const body=JSON.parse(r.stdout);error=body.error?.message||body.error||error;}catch{}throw Error(safe(error||'原生只读查询失败'));}
      if(r.email)observedEmail=r.email;if(r.tier)observedTier=r.tier;return r.stdout;
    };
    try{
      const models=parseAccountModels(await checked('models'));if(!models.length)throw Error('无法解析原生模型列表；保留上次目录');
      next.models=models;next.modelsUpdatedAt=this.now();
      const quotaStdout=await checked('quota'),quotas=parseAccountQuota(quotaStdout);
      observedTier||=parseQuotaTier(quotaStdout);
      if(this.closed||controller.signal.aborted)return;
      a=this.row(id);let data:Record<string,unknown>={};try{data=JSON.parse(a.data||'{}');}catch{}
      if(data.nativeExpectedEmail&&String(observedEmail||'').toLowerCase()!==String(data.nativeExpectedEmail).toLowerCase()){observedFailure='setup';observedEmail=undefined;throw Error('原生登录邮箱未确认或与原账号不一致；账号暂停调用，请核对授权时选择的邮箱。');}
      delete data.nativeExpectedEmail;delete data.error;
      this.store.transaction(()=>{
        this.store.exec("DELETE FROM agy_account_quota WHERE account_id=? AND window!='runtime'",id);
        for(const q of quotas)this.store.exec('INSERT INTO agy_account_quota VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,model,window) DO UPDATE SET remaining=excluded.remaining,reset_at=excluded.reset_at,updated_at=excluded.updated_at',id,q.model,q.window||'',q.remaining,q.resetAt||null,this.now());
        for(const r of this.store.all<{model:string;updated_at:number}>("SELECT model,updated_at FROM agy_account_quota WHERE account_id=? AND window='runtime'",id))
          if(r.updated_at<=started&&quotas.length&&(r.model==='*'||quotas.some(q=>quotaApplies(q,r.model))))this.store.exec("DELETE FROM agy_account_quota WHERE account_id=? AND model=? AND window='runtime'",id,r.model);
        this.store.exec("UPDATE agy_accounts SET state='ready',data=?,updated_at=? WHERE id=?",JSON.stringify(data),this.now(),id);
        if(observedEmail)applyAccountEmail(this.store,id,observedEmail,this.now());
        if(observedTier)applyAccountTier(this.store,id,observedTier,this.now());
        this.verificationLinks.delete(id);
        this.save(id,{...next,lastCheckedAt:this.now(),lastSuccessAt:this.now(),tierCheckedAt:this.now(),attempt:0,failureKind:undefined,blockedBy:undefined,nextRefreshAt:nextAccountCheck(this.now(),undefined,0,quotas,!!a.enabled)});
      });
    }catch(error){
      if(this.closed||controller.signal.aborted)return;
      try{a=this.row(id);}catch{return;}
      const raw=safe(error),kind=observedFailure||classifyAccountFailure(raw),message=summarizeAccountFailure(raw),attempt=(prior.attempt||0)+1;let data:Record<string,unknown>={};try{data=JSON.parse(a.data||'{}');}catch{}
      const blocking=['auth','restricted','quota','setup','verification'].includes(kind);
      const priorBlocking=prior.blockedBy||(a.state==='error'&&prior.failureKind&&['auth','restricted','quota','setup','verification'].includes(prior.failureKind)?prior.failureKind:undefined);
      const blockedBy=blocking?kind:priorBlocking;
      // Challenge URLs are account-scoped in-memory actions, not durable error text.
      if(kind==='verification'&&observedVerificationUrl)this.verificationLinks.set(id,{url:observedVerificationUrl,observedAt:this.now(),availableUntil:this.now()+verificationCacheMs});
      else if(kind!=='network')this.verificationLinks.delete(id);
      const hadUsableSnapshot=!!prior.lastSuccessAt||a.state==='ready'&&!data.oauthCredentialSaved;
      data.error=message;const state=!blocking&&hadUsableSnapshot&&!blockedBy?'ready':'error';this.store.exec("UPDATE agy_accounts SET state=?,data=?,updated_at=? WHERE id=?",state,JSON.stringify(data),this.now(),id);
      if(observedEmail)applyAccountEmail(this.store,id,observedEmail,this.now());
      this.save(id,{...next,lastCheckedAt:this.now(),failureKind:kind,blockedBy,attempt,nextRefreshAt:nextAccountCheck(this.now(),kind,attempt,[],!!a.enabled)});
    }finally{this.aborts.delete(id);}
  }
  exhausted(id:string,resetAt?:number){const o=this.observation(id),now=this.now();this.save(id,{...o,nextRefreshAt:Math.min(o.nextRefreshAt||Infinity,resetAt&&resetAt>now?resetAt+2000:now+60000)});this.onChanged(id);}
  forget(id:string){this.verificationLinks.delete(id);this.aborts.get(id)?.abort();this.store.exec('DELETE FROM agy_account_observations WHERE account_id=?',id);}
  async close(){this.closed=true;this.verificationLinks.clear();clearInterval(this.timer);clearTimeout(this.initial);for(const a of this.aborts.values())a.abort();await this.queue.catch(()=>{});}
}
