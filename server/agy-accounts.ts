import {networkEnvironment} from './network.js';
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import type {Config} from './config.js';
import type {Store} from './store.js';
import {safeAgyError} from './agy-driver.js';
import {HttpError} from './manager.js';
import {AgyOAuth} from './agy-oauth.js';
import {hasOnlyCdeCredential} from './agy-auth-layout.js';
import {cleanLegacyFailedAccounts} from './agy-account-cleanup.js';
import {defaultAccountLabels,pendingEmailLabel,normalizeExistingAccountLabels} from './agy-account-identity.js';
import {AgyAccountMonitor,type AccountReader} from './agy-account-monitor.js';
import {accountCanUse,accountHealth,aggregateAccountModels,quotaApplies,type AgyAccount} from '../shared/agy-accounts.js';
export type {AgyAccount,AgyQuota} from '../shared/agy-accounts.js';






const MAX_OAUTH_CREDENTIAL_BYTES=256*1024;
const OAUTH_CREDENTIAL_STORES:ReadonlyArray<readonly string[]>=[
 ['.gemini','antigravity-cli','antigravity-oauth-token'],
 ['.gemini','jetski-standalone-oauth-token'],
 ['.gemini','oauth_creds.json'],
];
function extractRefreshToken(raw:string):string|undefined {
 let parsed:any;try{parsed=JSON.parse(raw);}catch{return undefined;}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return undefined;
 const nested=parsed.token&&typeof parsed.token==='object'&&!Array.isArray(parsed.token)?parsed.token:null;
 for(const candidate of [nested?.refresh_token,parsed.refresh_token,nested?.refreshToken,parsed.refreshToken]){
  if(typeof candidate==='string'&&candidate.trim())return candidate.trim();
 }
 return undefined;
}
function readNonSymlinkRefreshToken(home:string):string {
 let homeStat;try{homeStat=lstatSync(home);}catch(e:any){if(e?.code==='ENOENT')throw new HttpError(409,'该账号尚未保存可复制的 RT，请先完成登录');throw e;}
 if(!homeStat.isDirectory()||homeStat.isSymbolicLink())throw new HttpError(409,'账号凭据目录包含符号链接或异常路径，已拒绝读取');
 for(const segments of OAUTH_CREDENTIAL_STORES){
  let current=home,missing=false;
  for(let i=0;i<segments.length-1;i++){
   current=join(current,segments[i]);
   let dirStat;try{dirStat=lstatSync(current);}catch(e:any){if(e?.code==='ENOENT'){missing=true;break;}throw e;}
   if(dirStat.isSymbolicLink()||!dirStat.isDirectory())throw new HttpError(409,'账号凭据目录包含符号链接或异常路径，已拒绝读取');
  }
  if(missing)continue;
  const file=join(current,segments[segments.length-1]);
  let fileStat;try{fileStat=lstatSync(file);}catch(e:any){if(e?.code==='ENOENT')continue;throw e;}
  if(fileStat.isSymbolicLink())throw new HttpError(409,'账号凭据文件为符号链接，已拒绝读取');
  if(!fileStat.isFile()||fileStat.size<=0||fileStat.size>MAX_OAUTH_CREDENTIAL_BYTES)continue;
  let fd:number|undefined;
  try{
   fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
   const opened=fstatSync(fd);
   if(!opened.isFile()||opened.size<=0||opened.size>MAX_OAUTH_CREDENTIAL_BYTES)continue;
   const token=extractRefreshToken(readFileSync(fd,'utf8'));
   if(token)return token;
  }catch(e:any){
   if(e instanceof HttpError)throw e;
   if(e?.code==='ELOOP')throw new HttpError(409,'账号凭据文件为符号链接，已拒绝读取');
  }finally{if(fd!==undefined)try{closeSync(fd);}catch{}}
 }
 throw new HttpError(409,'该账号尚未保存可复制的 RT，请先完成登录');
}

export class AgyAccounts {
 readonly root:string;readonly monitor:AgyAccountMonitor;readonly oauth:AgyOAuth;
 constructor(readonly config:Config,readonly store:Store,reader?:AccountReader,now?:()=>number){this.root=join(config.dataDir,'agy-accounts');mkdirSync(this.root,{recursive:true,mode:0o700});store.db.exec("CREATE TABLE IF NOT EXISTS agy_accounts(id TEXT PRIMARY KEY,label TEXT NOT NULL,email TEXT,tier TEXT,enabled INTEGER NOT NULL DEFAULT 1,priority INTEGER NOT NULL DEFAULT 100,state TEXT NOT NULL,data TEXT NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS agy_account_quota(account_id TEXT NOT NULL,model TEXT NOT NULL,window TEXT NOT NULL DEFAULT '',remaining REAL NOT NULL,reset_at INTEGER,updated_at INTEGER NOT NULL,PRIMARY KEY(account_id,model,window));");this.monitor=new AgyAccountMonitor(config,store,id=>this.home(id),id=>this.env(id),reader,now);this.oauth=new AgyOAuth(config,store,id=>this.home(id),id=>this.env(id),(id,label,email)=>{const previous=store.one<{data:string;email:string;label:string}>('SELECT data,email,label FROM agy_accounts WHERE id=?',id);const automatic=defaultAccountLabels.has(label),name=previous?.label||(automatic?(email||pendingEmailLabel):label);if(previous){const data=JSON.parse(previous.data||'{}');delete data.error;data.oauthCredentialSaved=true;data.nativeExpectedEmail=previous.email||undefined;data.authTransport='native-cli';store.exec("UPDATE agy_accounts SET state='verifying',data=?,updated_at=? WHERE id=?",JSON.stringify(data),Date.now(),id);}else store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,name,email||null,null,1,100,'verifying',JSON.stringify({oauthCredentialSaved:true,authTransport:'native-cli',labelSource:automatic?'email':'custom',...(email?{identitySource:'native-auth',identityUpdatedAt:Date.now()}:{})}),Date.now());store.exec('DELETE FROM agy_account_observations WHERE account_id=?',id);this.monitor.onChanged(id);void this.monitor.refresh(id).catch(()=>{});return name;});cleanLegacyFailedAccounts(store,this.root);normalizeExistingAccountLabels(store);this.oauth.accountStatus=id=>{const a=this.list().find(a=>a.id===id);if(!a)return {state:'removed'};return {state:a.verificationRequired?(a.failureKind?'failed':'pending'):a.state==='ready'?'ready':'failed',email:a.email,message:a.error,checkedAt:a.lastCheckedAt,canCompleteNativeLogin:a.canCompleteNativeLogin,verificationAction:a.verificationAction,requiresGoogleVerification:a.failureKind==='verification'||!!a.verificationAction};};}
 home(id:string){const p=join(this.root,id);mkdirSync(p,{recursive:true,mode:0o700});return p}
 env(id:string){return networkEnvironment({...process.env,HOME:this.home(id),SSH_CONNECTION:'pi-anywhere-account-isolation',NO_COLOR:'1',AGY_CLI_HIDE_LOGO:'1'})}
 list():AgyAccount[]{return this.store.all<any>('SELECT * FROM agy_accounts ORDER BY enabled DESC,priority,id').map(r=>{let data:any={};try{data=JSON.parse(r.data||'{}')}catch{}const o=this.monitor.observation(r.id);const account:AgyAccount={id:r.id,label:r.label,email:r.email||undefined,tier:r.tier||undefined,enabled:!!r.enabled,priority:r.priority,state:r.state,updatedAt:r.updated_at,credentialSaved:!!data.oauthCredentialSaved,verificationRequired:!!data.oauthCredentialSaved&&!o.lastSuccessAt,quotas:this.store.all<any>('SELECT model,window,remaining,reset_at resetAt FROM agy_account_quota WHERE account_id=? ORDER BY model,window',r.id),error:data.error?safeAgyError(data.error):undefined,...o,nextRefreshAt:this.monitor.nextCheck(r.id),refreshing:this.monitor.refreshing(r.id)};return {...account,health:accountHealth(account),verificationAction:this.monitor.verificationAction(r.id),canCompleteNativeLogin:account.verificationRequired&&account.failureKind==='setup'&&hasOnlyCdeCredential(this.home(account.id))};})}
 models(accountId?:string|null){return aggregateAccountModels(this.list(),accountId)}
 get(id:string){const a=this.list().find(x=>x.id===id);if(!a)throw new HttpError(404,'Antigravity 账号不存在');return a}
 choose(model:string,exclude:string[]=[]){const items=this.list().filter(a=>!exclude.includes(a.id)&&accountCanUse(a,model));const score=(a:AgyAccount)=>{const q=a.quotas.filter(q=>quotaApplies(q,model));return q.length?Math.min(...q.map(q=>q.remaining)):0.5};return items.sort((a,b)=>score(b)-score(a)||a.priority-b.priority)[0]}
 async startLogin(label='新账号',owner='local',operation?:string){return this.oauth.start(owner,label,operation);}
 async completeNativeLogin(id:string,owner:string,operation?:string){const a=this.get(id);if(this.monitor.isBusy(id))throw new HttpError(409,'该账号正在执行任务');if(!a.verificationRequired||!a.credentialSaved||!hasOnlyCdeCredential(this.home(id)))throw new HttpError(409,'这个账号不需要补全原生登录，请刷新状态');return this.oauth.start(owner,a.label,operation,{id,email:a.email});}
 submit(loginId:string,code:string,owner='local'){return this.oauth.submit(loginId,code,owner);}
 cancel(loginId:string,owner='local'){return this.oauth.cancel(loginId,owner);}
 async close(){await this.oauth.close();await this.monitor.close();}
 async refresh(id:string){await this.monitor.refresh(id);return this.get(id)}
 refreshToken(id:string):string{this.get(id);return readNonSymlinkRefreshToken(join(this.root,id));}
 markExhausted(id:string,model:string,resetAt?:number){this.get(id);const now=this.monitor.now(),window='runtime';this.store.exec('INSERT INTO agy_account_quota VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,model,window) DO UPDATE SET remaining=0,reset_at=excluded.reset_at,updated_at=excluded.updated_at',id,model||'*',window,0,resetAt||null,now);this.store.exec('UPDATE agy_accounts SET updated_at=? WHERE id=?',now,id);this.monitor.exhausted(id,resetAt);}
 update(id:string,b:{label?:string;enabled?:boolean;priority?:number}){this.get(id);if(b.label!==undefined){const data=JSON.parse(this.store.one<{data:string}>('SELECT data FROM agy_accounts WHERE id=?',id)?.data||'{}');data.labelSource='custom';this.store.exec('UPDATE agy_accounts SET label=?,data=?,updated_at=? WHERE id=?',b.label,JSON.stringify(data),Date.now(),id);}if(b.enabled!==undefined)this.store.exec('UPDATE agy_accounts SET enabled=?,updated_at=? WHERE id=?',Number(b.enabled),Date.now(),id);if(b.priority!==undefined)this.store.exec('UPDATE agy_accounts SET priority=?,updated_at=? WHERE id=?',b.priority,Date.now(),id);this.monitor.onChanged(id);return this.get(id)}
 remove(id:string){this.get(id);if(this.store.one("SELECT name FROM sqlite_master WHERE name='agy_native_route_archives'")&&this.store.all<{account_id:string;data:string}>("SELECT account_id,data FROM agy_native_route_archives WHERE state IN ('prepared','recovery-required')").some(r=>{if(r.account_id===id)return true;const data=JSON.parse(r.data);if(data.sourceAccount===id)return true;return Array.isArray(data.nativeIds)&&!!this.store.one("SELECT name FROM sqlite_master WHERE name='agy_native_owners'")&&data.nativeIds.some((nativeId:unknown)=>typeof nativeId==='string'&&!!this.store.one('SELECT native_id FROM agy_native_owners WHERE native_id=? AND account_id=?',nativeId,id));}))throw new HttpError(409,'此账号仍被待核对的原生历史归档引用，不能删除；请先准备账号续接，或暂时停用账号');if(this.store.one("SELECT name FROM sqlite_master WHERE name='agy_native_undo_backups'")&&this.store.all<{owners:string}>('SELECT owners FROM agy_native_undo_backups').some(b=>JSON.parse(b.owners).includes(id)))throw new HttpError(409,'此账号仍被原生回退备份引用，请保留账号目录；可以停用账号');if(this.monitor.isBusy(id))throw new HttpError(409,'此账号正在执行或校验原生任务，不能删除');if(this.store.one("SELECT name FROM sqlite_master WHERE name='agy_native_data_mounts'")&&this.store.one("SELECT m.root_id FROM agy_native_data_mounts m WHERE m.source_account=? AND (EXISTS (SELECT 1 FROM agy_chats s WHERE s.native_id=m.root_id) OR EXISTS (SELECT 1 FROM agy_chat_versions v WHERE v.native_id=m.root_id)) LIMIT 1",id))throw new HttpError(409,'此账号目录仍保存正在引用的主会话或子代理历史，不能删除；可以停用账号，历史继续保留');if(this.store.one("SELECT id FROM agy_oauth_logins WHERE account_id=? AND state IN ('starting','waiting','submitting','cancelling')",id))throw new HttpError(409,'请先完成或取消此账号正在进行的登录');this.monitor.forget(id);this.store.transaction(()=>{this.store.exec('DELETE FROM agy_account_quota WHERE account_id=?',id);this.store.exec('DELETE FROM agy_accounts WHERE id=?',id)});rmSync(this.home(id),{recursive:true,force:true});return {removed:true}}
}
