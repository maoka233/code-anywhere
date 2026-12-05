import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {lstatSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import type {Config} from './config.js';
import type {Store} from './store.js';
import {agyExecutable} from './agy-driver.js';
import {HttpError} from './manager.js';
import {nativeAccountEmail} from './agy-account-identity.js';
import {hasCredentialMaterial} from './agy-account-cleanup.js';
import {agyLoginActive,agyLoginWaitMs,agyLoginExchangeMs,nativeLoginUrl,loginCode,AgyLoginInputError,nativeLoginFailure,redactAuthError,type AgyLoginView,type AgyLoginState,type AgyLoginError,type AgyLoginAccountStatus} from '../shared/agy-oauth.js';
interface Options {waitMs?:number;exchangeMs?:number;urlMs?:number;stopMs?:number;now?:()=>number;}
interface Runtime {
  view:Omit<AgyLoginView,'serverNow'>;child:ChildProcessWithoutNullStreams;buffer:string;url?:string;home:string;
  digest?:string;secret?:string;closed:Promise<void>;timer?:ReturnType<typeof setTimeout>;
  stopped:boolean;disposed:boolean;terminal?:{state:AgyLoginState;error:AgyLoginError};
}
/** Auth-only process orchestration. Google tokens/PKCE remain owned by the CLI.
 * Receipts contain sanitized status only; no code, verifier, token or URL on disk. */
export class AgyOAuth {
  accountStatus:(id:string)=>AgyLoginAccountStatus|undefined=()=>undefined;
  private runtimes=new Map<string,Runtime>();private closing=false;
  readonly waitMs:number;readonly exchangeMs:number;readonly urlMs:number;readonly stopMs:number;readonly now:()=>number;
  constructor(readonly config:Config,readonly store:Store,readonly home:(id:string)=>string,readonly environment:(id:string)=>NodeJS.ProcessEnv,readonly onSaved:(id:string,label:string,email?:string)=>string|void,options:Options={}){
    this.waitMs=options.waitMs??agyLoginWaitMs;this.exchangeMs=options.exchangeMs??agyLoginExchangeMs;this.urlMs=options.urlMs??20000;this.stopMs=options.stopMs??1500;this.now=options.now??Date.now;
    store.db.exec('CREATE TABLE IF NOT EXISTS agy_oauth_logins(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,operation_id TEXT NOT NULL UNIQUE,account_id TEXT NOT NULL,label TEXT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
    for(const row of store.all<{id:string;data:string}>("SELECT id,data FROM agy_oauth_logins WHERE state IN ('starting','waiting','submitting','cancelling')")){
      const v=JSON.parse(row.data);v.state='interrupted';v.updatedAt=this.now();v.error={code:'host_restarted',message:'Mac 服务已重新启动，原登录进程无法继续。请重新获取链接；旧授权码不要再次提交。'};
      store.exec('UPDATE agy_oauth_logins SET state=?,data=?,updated_at=? WHERE id=?',v.state,JSON.stringify(v),v.updatedAt,row.id);
      if(typeof v.accountId==='string'&&/^[0-9a-f-]{36}$/i.test(v.accountId)&&!store.one('SELECT id FROM agy_accounts WHERE id=?',v.accountId)){const staging=this.home(v.accountId);if(!hasCredentialMaterial(staging))try{rmSync(staging,{recursive:true,force:true});}catch{}}
    }
  }
  private save(r:Runtime){r.view.updatedAt=this.now();this.store.exec('UPDATE agy_oauth_logins SET state=?,data=?,updated_at=? WHERE id=?',r.view.state,JSON.stringify(r.view),r.view.updatedAt,r.view.loginId);}
  private own(id:string,owner:string){const row=this.store.one<{data:string}>('SELECT data FROM agy_oauth_logins WHERE id=? AND owner_id=?',id,owner);if(!row)throw new HttpError(404,'没有找到本设备的登录流程，请重新获取链接');return JSON.parse(row.data) as Omit<AgyLoginView,'serverNow'>;}
  status(id:string,owner:string):AgyLoginView {const v=this.own(id,owner),r=this.runtimes.get(id);const account=v.state==='succeeded'?this.store.one<{label:string}>('SELECT label FROM agy_accounts WHERE id=?',v.accountId):undefined;const verification=v.state==='succeeded'?this.accountStatus(v.accountId):undefined;return {...v,...(account?{label:account.label}:{}),...(verification?{account:verification}:{}),serverNow:this.now(),...(v.state==='waiting'&&r?.url?{url:r.url}:{})};}
  latest(owner:string):AgyLoginView|null {const row=this.store.one<{id:string}>('SELECT id FROM agy_oauth_logins WHERE owner_id=? AND updated_at>? ORDER BY created_at DESC,rowid DESC LIMIT 1',owner,this.now()-60*60*1000);return row?this.status(row.id,owner):null;}
  activeCount(){return [...this.runtimes.values()].filter(r=>agyLoginActive(r.view.state)).length;}
  async start(owner:string,label:string,operation:string=randomUUID(),target?:{id:string;email?:string}):Promise<AgyLoginView>{
    if(this.closing)throw new HttpError(503,'服务正在关闭，请稍后登录');
    const previous=this.store.one<{id:string;owner_id:string;label:string;account_id:string;data:string}>('SELECT id,owner_id,label,account_id,data FROM agy_oauth_logins WHERE operation_id=?',operation);
    if(previous){if(previous.owner_id!==owner||previous.label!==label||!!JSON.parse(previous.data).repair!==!!target||target&&previous.account_id!==target.id)throw new HttpError(409,'登录操作编号已用于另一个请求');return this.status(previous.id,owner);}
    const active=this.store.one<{id:string;account_id:string}>("SELECT id,account_id FROM agy_oauth_logins WHERE owner_id=? AND state IN ('starting','waiting','submitting','cancelling') ORDER BY created_at DESC LIMIT 1",owner);if(active){if(target&&active.account_id!==target.id)throw new HttpError(409,'请先完成或取消当前登录，再补全其他账号');return this.status(active.id,owner);}
    if(this.activeCount()>=3)throw new HttpError(429,'已有多个登录流程，请先完成或取消后再添加');
    const exe=agyExecutable(this.config);if(!exe)throw new HttpError(409,'官方 agy 未安装');
    if(target&&this.store.one("SELECT id FROM agy_oauth_logins WHERE account_id=? AND state IN ('starting','waiting','submitting','cancelling')",target.id))throw new HttpError(409,'此账号已有认证正在进行，请先完成或取消');
    const id=randomUUID(),accountId=target?.id||randomUUID(),at=this.now(),home=this.home(accountId);
    const view:Runtime['view']={loginId:id,accountId,label,state:'starting',createdAt:at,updatedAt:at,expiresAt:at+this.urlMs,credentialSaved:false,transport:'native-cli',...(target?{repair:true,expectedEmail:target.email}:{})};
    this.store.exec('INSERT INTO agy_oauth_logins VALUES(?,?,?,?,?,?,?,?,?)',id,owner,operation,accountId,label,'starting',JSON.stringify(view),at,at);
    const env={...this.environment(accountId)};
    for(const key of ['AGY_CLI_CDE_AUTH_ACTION','GEMINI_API_KEY','GOOGLE_API_KEY','GOOGLE_APPLICATION_CREDENTIALS','JETSKI_OAUTH_TOKEN','AGY_ADC_AUTH'])delete (env as NodeJS.ProcessEnv)[key];
    // Use the normal CLI's own interactive authentication, not its separate CDE store.
    // The helper controls only the login terminal and never reads or moves credentials.
    let child:ChildProcessWithoutNullStreams;
    try{child=spawn('python3',[join(this.config.root,'scripts/agy-native-login.py'),exe],{cwd:home,env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});}catch(error){
      const failed={...view,state:'failed',updatedAt:this.now(),error:nativeLoginFailure(error,1)};this.store.exec('UPDATE agy_oauth_logins SET state=?,data=?,updated_at=? WHERE id=?','failed',JSON.stringify(failed),failed.updatedAt,id);if(!hasCredentialMaterial(home))try{rmSync(home,{recursive:true,force:true});}catch{}throw new HttpError(500,failed.error.message);
    }
    let closed!:()=>void;const r:Runtime={view,child,buffer:'',home,stopped:false,disposed:false,closed:new Promise<void>(resolve=>{closed=resolve;})};this.runtimes.set(id,r);
    const receive=(s:string)=>{
      if(r.disposed)return;r.buffer=(r.buffer+s).slice(-64000);
      if(r.view.state!=='starting')return;const url=nativeLoginUrl(r.buffer);if(!url)return;
      r.url=url;r.view.state='waiting';r.view.expiresAt=this.now()+this.waitMs;this.save(r);clearTimeout(r.timer);
      r.timer=setTimeout(()=>void this.stop(r,'expired',{code:'login_expired',message:'本次登录等待已到期，请重新获取链接并授权。旧码无法用于新的登录流程。'}),this.waitMs);r.timer.unref();
    };
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',receive);child.stderr.on('data',receive);
    child.stdin.on('error',e=>{if(!r.stopped&&!r.disposed)r.buffer+='\n'+redactAuthError(e);});
    child.on('error',e=>{r.buffer+='\n'+redactAuthError(e);});
    child.once('close',(code,signal)=>{try{this.finish(r,code,signal);}finally{closed();}});
    r.timer=setTimeout(()=>void this.stop(r,'failed',{code:'url_timeout',message:'等待官方登录链接超时。请检查 Mac 的 wn 通道和原生 CLI，再重新获取链接。'}),this.urlMs);r.timer.unref();
    // The HTTP request is short. Slow startup/exchange is observed via status,
    // rather than racing the browser's 25-second request timeout.
    await Promise.race([r.closed,new Promise<void>(resolve=>{const t=setTimeout(resolve,500);t.unref();})]);return this.status(id,owner);
  }
  private credentialExists(r:Runtime){try{const s=lstatSync(join(r.home,'.gemini/antigravity-cli/antigravity-oauth-token'));return s.isFile()&&!s.isSymbolicLink()&&s.size>0;}catch{return false;}}
  private finish(r:Runtime,code:number|null,signal:string|null){
    if(r.disposed)return;clearTimeout(r.timer);r.disposed=true;
    if(r.terminal){r.view.state=r.terminal.state;r.view.error=r.terminal.error;}
    else if(code===0&&r.digest&&this.credentialExists(r)){
      try{const email=nativeAccountEmail(r.buffer),label=this.onSaved(r.view.accountId,r.view.label,email);if(label)r.view.label=label;r.view.state='succeeded';r.view.credentialSaved=true;r.view.error=undefined;}catch(e){r.view.state='failed';r.view.error={code:'registration_failed',message:'原生凭据已写入，但账号池登记失败；文件已保留，请检查服务状态。',detail:redactAuthError(e)};r.view.credentialSaved=true;}
    }else{r.view.state='failed';r.view.error=code===0?{code:'credential_unconfirmed',message:'原生进程已退出，但未确认凭据已保存；不会把账号误报为登录成功。'}:nativeLoginFailure(redactAuthError(r.buffer,[r.secret||'']),code,signal);}
    this.save(r);r.secret=undefined;r.buffer='';r.url=undefined;this.runtimes.delete(r.view.loginId);
    // Only the fresh staging HOME belongs to this attempt. Never touch existing
    // accounts or a file that the CLI may have successfully saved before exit.
    if(!r.view.credentialSaved&&!hasCredentialMaterial(r.home)&&!this.store.one('SELECT id FROM agy_accounts WHERE id=?',r.view.accountId))try{rmSync(r.home,{recursive:true,force:true});}catch{/* The private staging directory can be cleaned later; never crash the host on cleanup. */}
  }
  submit(id:string,input:string,owner:string):AgyLoginView {
    this.own(id,owner);const r=this.runtimes.get(id);if(!r||!agyLoginActive(r.view.state))return this.status(id,owner);
    if(r.view.state==='cancelling')return this.status(id,owner);
    if(r.view.state==='starting'||!r.url)throw new HttpError(409,'官方登录链接尚未生成，请稍候');
    if(r.view.state==='waiting'&&this.now()>=r.view.expiresAt){void this.stop(r,'expired',{code:'login_expired',message:'本次等待已过期，请重新获取链接；不要提交旧授权码。'});return this.status(id,owner);}
    let code:string;try{code=loginCode(input,r.url);}catch(e){if(e instanceof AgyLoginInputError)throw new HttpError(400,e.message);throw e;}
    const digest=createHash('sha256').update(code).digest('hex');
    if(r.digest){if(r.digest!==digest)throw new HttpError(409,'本次登录已经提交了另一段授权码，正在核对原提交结果，不会重复兑换');return this.status(id,owner);}
    clearTimeout(r.timer);r.digest=digest;r.secret=code;r.view.state='submitting';r.view.expiresAt=this.now()+this.exchangeMs;this.save(r);
    r.timer=setTimeout(()=>void this.stop(r,'failed',{code:'exchange_timeout',message:'授权码提交后，原生程序未在两分钟内返回确认。请查看详情并重新授权，不会自动重复兑换这段码。'}),this.exchangeMs);r.timer.unref();
    try{r.child.stdin.write(code+'\n');}catch(e){void this.stop(r,'failed',nativeLoginFailure(e,1));}
    return this.status(id,owner);
  }
  private async stop(r:Runtime,state:AgyLoginState,error:AgyLoginError){
    if(r.disposed)return;if(r.stopped){await r.closed;return;}r.stopped=true;r.terminal={state,error};clearTimeout(r.timer);
    r.view.state=state==='cancelled'?'cancelling':state;r.view.error=error;this.save(r);
    const kill=(signal:NodeJS.Signals)=>{try{if(r.child.pid&&process.platform!=='win32')process.kill(-r.child.pid,signal);else r.child.kill(signal);}catch{}};
    kill('SIGTERM');await Promise.race([r.closed,new Promise<void>(resolve=>setTimeout(resolve,this.stopMs))]);
    if(!r.disposed){kill('SIGKILL');await Promise.race([r.closed,new Promise<void>(resolve=>setTimeout(resolve,this.stopMs))]);}
  }
  async cancel(id:string,owner:string){this.own(id,owner);const r=this.runtimes.get(id);if(r)await this.stop(r,'cancelled',{code:'cancelled',message:'本次登录已取消。重新登录会生成新的链接，旧授权码不再用于此流程。'});return this.status(id,owner);}
  async close(){this.closing=true;await Promise.all([...this.runtimes.values()].map(r=>this.stop(r,'interrupted',{code:'host_stopped',message:'Mac 服务停止，本次登录已中断。请重新获取链接，不要重复提交旧码。'})));}
}
