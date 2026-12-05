import {NativeAgyHistoryError} from './agy-history-error.js';
import {agyHistoryCompatibility,assertAgyHistoryIdentity,AgyHistoryExecutableChanged,type AgyHistoryIdentity} from './agy-history-compatibility.js';
import {probeAgyHistoryCompatibility} from './agy-history-compatibility-probe.js';
import {spawn,type ChildProcessWithoutNullStreams,execFile} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';import {promisify} from 'node:util';
import {mkdtempSync,readFileSync,existsSync,rmSync,chmodSync,realpathSync,lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';import {pathToFileURL} from 'node:url';import {request} from 'node:http';
import type {Config} from './config.js';import {agyExecutable} from './agy-driver.js';import {networkEnvironment} from './network.js';
const runFile=promisify(execFile),sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
export interface NativeAgyStep {type:string;status?:string;metadata?:Record<string,any>;userInput?:Record<string,any>;[key:string]:any;}
export interface NativeAgyTrajectory {id:string;steps:NativeAgyStep[];status:string;fingerprint:string;}
export interface AgyHistoryContext {config:Config;cwd:string;home:string;nativeId:string;}
export interface NativeAgyRevertFile {fileUri:string;actionType:string;diff:{lines:Array<{text?:string;type:string}>};}
export interface NativeAgyRevertPreview {codeEditPreviews:NativeAgyRevertFile[];}
export interface NativeAgyHistoryConnection {assertExclusive?(paths:string[]):Promise<void>;previewRevert?(id:string,inclusiveStep:number):Promise<NativeAgyRevertPreview>;revertInPlace?(source:NativeAgyTrajectory,inclusiveStep:number,conversationOnly:boolean):Promise<Record<string,any>>;read(id:string):Promise<NativeAgyTrajectory>;forkAll(source:NativeAgyTrajectory):Promise<string>;rewindConversation(id:string,inclusiveStep:number,source:NativeAgyTrajectory):Promise<void>;close():Promise<void>;}
export type NativeAgyHistoryFactory=(context:AgyHistoryContext)=>Promise<NativeAgyHistoryConnection>;
export const openIsolatedAgyHistorySymbol=Symbol('pa.agy.openIsolatedHistory');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const nativeAgyText=(s:NativeAgyStep):string=>Array.isArray(s.userInput?.items)?s.userInput!.items.filter((x:any)=>typeof x.text==='string').map((x:any)=>x.text).join('\n'):'';
// JSON object-key order is not part of the native history contract. Arrays are.
export const canonicalNativeJson=(v:any):string=>JSON.stringify(stableNativeValue(v));
function stableNativeValue(v:any):any {if(Array.isArray(v))return v.map(stableNativeValue);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,stableNativeValue(v[k])]));return v;}
export const nativeAgyStepPayload=(s:NativeAgyStep)=>canonicalNativeJson(Object.fromEntries(Object.entries(s).filter(([key])=>key!=='metadata')));
export const nativeAgyFingerprint=(steps:NativeAgyStep[])=>createHash('sha256').update(JSON.stringify(steps.map(nativeAgyStepPayload))).digest('hex');
export function parseNativeAgyTrajectory(value:any,id:string):NativeAgyTrajectory {
 if(!value?.trajectory||value.trajectory.cascadeId!==id||(value.trajectory.steps!==undefined&&!Array.isArray(value.trajectory.steps)))throw Error('原生历史身份或结构不匹配，没有猜测消息位置');
 const steps=(value.trajectory.steps||[]) as NativeAgyStep[],total=Number(value.numTotalSteps??steps.length);
 if(total!==steps.length||steps.length>25000)throw Error('原生历史返回不完整，无法安全回退');
 if(steps.some(s=>!s||typeof s.type!=='string'))throw Error('原生步骤结构不兼容');
 return {id,steps,status:String(value.status||''),fingerprint:nativeAgyFingerprint(steps)};
}
/** The installed CLI's own authenticated loopback Connect interface. The app
 * configures a random per-process CSRF token; it does not disable protection or
 * touch provider credentials. No user/agent messages are ever written to stdin.
 * Legacy forks and explicitly confirmed same-ID native undo are distinct APIs. */
export class NativeAgyHistoryClient implements NativeAgyHistoryConnection {
 private ownershipUnconfirmed=false;private initializedNativeId='';private initializationError='';private initBuffer='';
 private child!:ChildProcessWithoutNullStreams;private dir='';private port=0;private csrf:string=randomUUID();private ended=false;private exited:Promise<void>=Promise.resolve();private allowed=new Set<string>();private forked=new Set<string>();private closing=false;
 private constructor(private ctx:AgyHistoryContext,private executable:string,private identity?:AgyHistoryIdentity,private snapshotOnly=false){}
 static async verifyInstalled(config:Config):Promise<AgyHistoryIdentity>{
  for(let attempt=0;attempt<2;attempt++){
   const executable=agyExecutable(config);if(!executable)throw Error('官方 agy 未安装');
   try{return await agyHistoryCompatibility.ensure(config,executable,()=>probeAgyHistoryCompatibility(config,executable,c=>this.openIsolated(c)));}
   catch(error){if(!(error instanceof AgyHistoryExecutableChanged)||attempt===1)throw error;}
  }
  throw new AgyHistoryExecutableChanged();
 }
 static async open(ctx:AgyHistoryContext){
  if(!uuid.test(ctx.nativeId))throw Error('原生会话编号不合法');
  const identity=await this.verifyInstalled(ctx.config);
  return this.openController(ctx,identity.executable,identity);
 }
 /** Read an online-backup copy under a disposable HOME. The original account
  * is never opened by this controller, and no credentials are copied. The
  * installed executable still requires ordinary compatibility admission. */
 static async readSnapshot(ctx:AgyHistoryContext):Promise<NativeAgyTrajectory>{
  const home=realpathSync(ctx.home),prefix=realpathSync(ctx.config.dataDir)+'/agy-history-snapshot-';
  if(process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')||!home.startsWith(prefix)||home.slice(prefix.length).includes('/')||lstatSync(ctx.home).isSymbolicLink())throw Error('原生历史快照必须在私有隔离目录中读取');
  if(!uuid.test(ctx.nativeId))throw Error('原生历史快照编号不合法');
  const identity=await this.verifyInstalled(ctx.config),self=new NativeAgyHistoryClient(ctx,identity.executable,identity,true);
  try{
   await self.start();const first=await self.read(ctx.nativeId),second=await self.read(ctx.nativeId);
   if(first.status!=='CASCADE_RUN_STATUS_IDLE'||second.status!==first.status||canonicalNativeJson(first.steps)!==canonicalNativeJson(second.steps))throw Error('旧历史快照未稳定空闲，未切换账号');
   assertAgyHistoryIdentity(ctx.config,identity);return second;
  }finally{await self.close();}
 }
 // Only the isolated local fixture can reach this private factory. There is no
 // environment/config/API switch that skips validation for a user's history.
 static [openIsolatedAgyHistorySymbol](ctx:AgyHistoryContext){
  return this.openIsolated(ctx);
 }
 private static async openIsolated(ctx:AgyHistoryContext){
  const executable=agyExecutable(ctx.config);if(!executable)throw Error('隔离验证程序不可用');
  return this.openController(ctx,executable);
 }
 private static async openController(ctx:AgyHistoryContext,executable:string,identity?:AgyHistoryIdentity){
  const self=new NativeAgyHistoryClient(ctx,executable,identity);
  try{await self.start();return self;}catch(error){
   try{await self.close();}catch(closeError){throw closeError;}
   throw error;
  }
 }
 private async start(){
  if(!uuid.test(this.ctx.nativeId))throw Error('原生会话编号不合法');this.allowed.add(this.ctx.nativeId);
  const executable=this.executable;
  if(this.identity)assertAgyHistoryIdentity(this.ctx.config,this.identity);
  this.dir=mkdtempSync(join(this.ctx.config.dataDir,'agy-history-control-'));chmodSync(this.dir,0o700);const log=join(this.dir,'native.log');
  let env=networkEnvironment({...process.env,HOME:this.ctx.home,SSH_CONNECTION:'pi-anywhere-history-control',NO_COLOR:'1'});
  for(const key of ['AGY_CLI_CDE_AUTH_ACTION','GEMINI_API_KEY','GOOGLE_API_KEY','JETSKI_OAUTH_TOKEN','GOOGLE_APPLICATION_CREDENTIALS','AGY_ADC_AUTH','PI_ANYWHERE_AGY_SOCKET','PI_ANYWHERE_AGY_TOKEN'])delete env[key];
  const nativeArgs=['--csrf_token='+this.csrf,'--input-format','stream-json','--output-format','stream-json','--conversation',this.ctx.nativeId,'--log-file',log];
  let launch=[executable,...nativeArgs];
  if(this.snapshotOnly){
   const temp=join(this.ctx.home,'tmp');mkdirSync(temp,{recursive:true,mode:0o700});
   // The synthetic key only permits startup; stdin stays empty, and any
   // accidental model/network request is blocked by the OS and a dead loopback.
   env={HOME:this.ctx.home,PATH:'/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:temp,SSH_CONNECTION:'pi-anywhere-isolated-history',NO_COLOR:'1',GEMINI_API_KEY:'history-snapshot-no-model',GOOGLE_GEMINI_BASE_URL:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost,::1'};
   const profile='(version 1)(allow default)(deny file-write*)(allow file-write* (subpath '+JSON.stringify(this.ctx.home)+') (subpath '+JSON.stringify(this.dir)+') (literal "/dev/null"))(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))(deny file-read* (subpath '+JSON.stringify(join(this.ctx.config.dataDir,'agy-accounts'))+')'+(process.env.HOME?' (subpath '+JSON.stringify(join(process.env.HOME,'.gemini'))+') (subpath '+JSON.stringify(join(process.env.HOME,'.config/gcloud'))+')':'')+')';
   launch=['/usr/bin/sandbox-exec','-p',profile,executable,...nativeArgs];
  }
  const child=this.child=spawn(process.execPath,[join(this.ctx.config.root,'scripts/agy-worker.mjs'),...launch],{cwd:this.ctx.cwd,env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
  this.exited=new Promise(resolve=>child.once('close',(code,signal)=>{this.ended=true;this.ownershipUnconfirmed=code===125||signal==='SIGKILL';resolve();}));let startupError=false,streamBytes=0;child.on('error',()=>startupError=true);child.stdin.on('error',()=>{});
  child.stdout.on('data',b=>{streamBytes+=b.length;if(streamBytes>1000000){this.signal('SIGTERM');return;}this.initBuffer+=b.toString('utf8');let end:number;while((end=this.initBuffer.indexOf('\n'))>=0){const line=this.initBuffer.slice(0,end);this.initBuffer=this.initBuffer.slice(end+1);try{const event=JSON.parse(line);if(event.event==='init')this.initializedNativeId=String(event.conversation_id||'');else if(event.event==='result')this.initializationError='原生会话初始化未成功，不能读取文件撤销预览';}catch{}}});child.stderr.resume();
  for(let i=0;i<180;i++){if(startupError||this.ended)throw Error('无法启动原生历史控制进程');if(existsSync(log)){const text=readFileSync(log,'utf8');const match=text.match(/random port at (\d+) for HTTP(?:\r?\n|$)/);if(match){this.port=Number(match[1]);break;}}await sleep(100);}
  if(this.port<1||this.port>65535)throw Error('原生历史控制接口启动超时');
  if(this.identity)assertAgyHistoryIdentity(this.ctx.config,this.identity);
 }
 private signal(s:NodeJS.Signals){try{if(this.child?.pid&&process.platform!=='win32')process.kill(-this.child.pid,s);else this.child?.kill(s);}catch{}}
 private rpc(method:'GetCascadeTrajectory'|'ForkConversation'|'RevertToCascadeStep'|'GetRevertPreview',body:Record<string,unknown>):Promise<any>{
  if(this.closing||this.ended)return Promise.reject(Error('原生历史控制进程已关闭'));
  if(this.identity){try{assertAgyHistoryIdentity(this.ctx.config,this.identity);}catch(error){return Promise.reject(error);}}
  return new Promise((resolve,reject)=>{const payload=JSON.stringify(body);const req=request({host:'127.0.0.1',port:this.port,path:'/exa.language_server_pb.LanguageServerService/'+method,method:'POST',headers:{'Content-Type':'application/json','Connect-Protocol-Version':'1','x-codeium-csrf-token':this.csrf,'Content-Length':Buffer.byteLength(payload)}},res=>{let bytes=0;const chunks:Buffer[]=[];res.on('data',chunk=>{bytes+=chunk.length;if(bytes>128*1024*1024){req.destroy(Error('原生历史响应超过安全上限'));return;}chunks.push(chunk);});res.on('error',()=>reject(Error('原生历史响应中断')));res.on('end',()=>{let value:any;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{reject(Error('原生历史控制响应不是 JSON'));return;}if(res.statusCode!==200){reject(new NativeAgyHistoryError(method,res.statusCode,value));return;}resolve(value);});});const deadline=setTimeout(()=>req.destroy(Error('原生历史控制超时；不会自动重放')),40000);deadline.unref();req.on('close',()=>clearTimeout(deadline));req.setTimeout(35000,()=>req.destroy(Error('原生历史控制超时；不会自动重放')));req.on('error',error=>reject(Error(error.message.includes('安全上限')||error.message.includes('超时')?error.message:'无法连接原生历史控制接口')));req.end(payload);});
 }
 async read(id:string){if(!uuid.test(id)||!this.allowed.has(id))throw Error('历史控制会话不属于本次操作');return parseNativeAgyTrajectory(await this.rpc('GetCascadeTrajectory',{cascadeId:id}),id);}
 async forkAll(source:NativeAgyTrajectory){
  if(source.id!==this.ctx.nativeId||source.status!=='CASCADE_RUN_STATUS_IDLE'||!source.steps.length)throw Error('原生会话不是可分支的空闲历史');
  const out=await this.rpc('ForkConversation',{sourceCascadeId:source.id,forkAtStepIndex:source.steps.length-1,targetForkWorkspace:'FORK_TARGET_CURRENT_WORKSPACE',sourceWorkspaceUris:[pathToFileURL(this.ctx.cwd).href]});const id=out.newCascadeId;
  if(typeof id!=='string'||!uuid.test(id)||id===source.id||Number(out.forkedAtStepIndex)!==source.steps.length-1||out.newWorkspaceUri||out.warnings?.length)throw Error('原生分支回执未通过核对，当前会话未改变');
  this.allowed.add(id);this.forked.add(id);return id;
 }
 async rewindConversation(id:string,inclusiveStep:number,source:NativeAgyTrajectory){
  if(!this.forked.has(id)||id===source.id||!Number.isSafeInteger(inclusiveStep)||inclusiveStep<0||inclusiveStep>=source.steps.length)throw Error('只允许回退本次新建的原生分支');
  const planModel=source.steps.findLast(s=>s.userInput?.userConfig?.plannerConfig?.planModel)?.userInput?.userConfig?.plannerConfig?.planModel;
  if(typeof planModel!=='string'||!planModel.startsWith('MODEL_'))throw Error('原生历史缺少模型配置，未猜测回退参数');
  await this.rpc('RevertToCascadeStep',{cascadeId:id,stepIndex:inclusiveStep,conversationOnly:true,overrideConfig:{plannerConfig:{planModel}}});
 }
 /** Direct mutation requires this controller to be the sole native-history writer. */
 async assertExclusive(paths:string[]):Promise<void>{
  if(process.platform!=='darwin')throw Error('原生直接回退的进程独占尚未验证本平台');
  const files=paths.flatMap(p=>[p,p+'-wal',p+'-shm']).filter(existsSync);if(!files.length)throw Error('原生回退存储未找到');
  let holders='';try{holders=(await runFile('/usr/sbin/lsof',['-t','--',...files],{timeout:10000,maxBuffer:128*1024})).stdout;}catch(e:any){if(e.code!==1)throw Error('无法核对原生历史占用，未回退');}
  const rows=(await runFile('/bin/ps',['-axo','pid=,ppid='],{encoding:'utf8',timeout:8000})).stdout.split('\n').map(l=>l.trim().split(/\s+/).map(Number));const allowed=new Set<number>([this.child.pid!]);for(let i=0;i<12;i++)for(const[pid,parent]of rows)if(allowed.has(parent))allowed.add(pid);
  if(holders.trim().split(/\s+/).filter(Boolean).some(p=>!allowed.has(Number(p))))throw Error('原生历史仍被其他执行器打开，未回退');
 }
 private async nativeReady(){const end=Date.now()+30000;while(!this.initializedNativeId&&!this.initializationError&&!this.ended&&!this.closing&&Date.now()<end)await sleep(50);if(this.initializedNativeId!==this.ctx.nativeId)throw Error(this.initializationError||'原生会话仍未初始化，文件撤销预览未就绪');}
 async previewRevert(id:string,inclusiveStep:number):Promise<NativeAgyRevertPreview>{
  await this.nativeReady();
  if(id!==this.ctx.nativeId||!this.allowed.has(id)||!Number.isSafeInteger(inclusiveStep)||inclusiveStep< -1)throw Error('原生回退预览的身份或位置无效');
  const out=await this.rpc('GetRevertPreview',{cascadeId:id,stepIndex:inclusiveStep});
  if(!out||typeof out!=='object'||Object.keys(out).some(k=>k!=='codeEditPreviews')||out.codeEditPreviews!==undefined&&!Array.isArray(out.codeEditPreviews))throw Error('原生文件预览格式尚未适配');
  const files=out.codeEditPreviews||[];if(files.length>200)throw Error('原生文件预览超过200项，请缩小回退范围');
  for(const f of files)if(typeof f.fileUri!=='string'||typeof f.actionType!=='string'||!Array.isArray(f.diff?.lines)||f.diff.lines.length>100000||f.diff.lines.some((l:any)=>typeof l.type!=='string'||l.text!==undefined&&typeof l.text!=='string'))throw Error('原生文件预览不完整，未执行撤销');
  return {codeEditPreviews:files};
 }
 /** Explicit native undo. -1 is the verified before-first-message boundary;
  * protobuf omits the empty steps array afterwards, but cascadeId is retained. */
 async revertInPlace(source:NativeAgyTrajectory,inclusiveStep:number,conversationOnly:boolean):Promise<Record<string,any>>{
  await this.nativeReady();
  if(source.id!==this.ctx.nativeId||source.status!=='CASCADE_RUN_STATUS_IDLE'||!Number.isSafeInteger(inclusiveStep)||inclusiveStep< -1||inclusiveStep>=source.steps.length)throw Error('原生直接回退参数无效');
  const planModel=source.steps.findLast(s=>s.userInput?.userConfig?.plannerConfig?.planModel)?.userInput?.userConfig?.plannerConfig?.planModel;
  if(typeof planModel!=='string'||!planModel.startsWith('MODEL_'))throw Error('原生历史缺少模型配置，未猜测回退参数');
  return this.rpc('RevertToCascadeStep',{cascadeId:source.id,stepIndex:inclusiveStep,conversationOnly,overrideConfig:{plannerConfig:{planModel}}});
 }
 private exitUnconfirmed(message:string){return Object.assign(Error(message),{code:'AGY_HISTORY_EXIT_UNCONFIRMED',controller:{wrapperPid:this.child?.pid,nativeId:this.ctx.nativeId,home:this.ctx.home,controlDirectory:this.dir,processEnded:this.ended,ownershipUnconfirmed:this.ownershipUnconfirmed,snapshotOnly:this.snapshotOnly}});}
 async close(){if(this.closing){if(this.child&&(!this.ended||this.ownershipUnconfirmed))throw this.exitUnconfirmed('历史控制进程退出仍未确认');return;}this.closing=true;if(this.child){this.child.stdin.end();await Promise.race([this.exited,sleep(600)]);if(!this.ended){this.signal('SIGTERM');await Promise.race([this.exited,sleep(7000)]);}if(!this.ended){this.signal('SIGKILL');await Promise.race([this.exited,sleep(700)]);}if(!this.ended||this.ownershipUnconfirmed)throw this.exitUnconfirmed('历史控制进程退出未确认');}if(this.dir)rmSync(this.dir,{recursive:true,force:true});this.csrf='';}
}
