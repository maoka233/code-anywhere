import {agyAttachmentCompatibility,assertAgyAttachmentIdentity,AgyAttachmentExecutableChanged,type AgyAttachmentIdentity} from './agy-attachment-compatibility.js';
import {probeAgyAttachmentCompatibility} from './agy-attachment-compatibility-probe.js';
import {agyHistoryCompatibility} from './agy-history-compatibility.js';
import {NativeAgyHistoryClient,openIsolatedAgyHistorySymbol} from './agy-native-history.js';
import {AgyModelControlCache} from './agy-model-controls.js';
import {agyEffectiveEffort,defaultAgyModelControl,type AgyModelControl} from '../shared/agy-model-controls.js';
import {networkEnvironment} from './network.js';
import {spawn, execFile, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {promisify} from 'node:util';
import {StringDecoder} from 'node:string_decoder';
import {existsSync, realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, join} from 'node:path';
import type {Config} from './config.js';
import type {AgySession, AgyStatus, AgyModel} from '../shared/agy.js';
import {AgyHookBridge, installAgyHooks, type AgyHookInput, type AgyHookDecision} from './agy-hooks.js';
import {agyLaunchSchema,defaultAgyLaunch} from '../shared/agy-controls.js';
import {parseAccountModels} from '../shared/agy-accounts.js';
const runFile=promisify(execFile);
export function agyLaunchArguments(session:AgySession,control?:AgyModelControl):string[]{
  const launch=agyLaunchSchema.parse(session.launch||defaultAgyLaunch());
  const args=['--input-format','stream-json','--output-format','stream-json','--print-timeout','0'];
  const selected=agyEffectiveEffort(session.model,session.effort,control);if(selected.argument)args.push('--effort',selected.argument);
  if(session.native_id)args.push('--conversation',session.native_id);
  if(session.model)args.push('--model',session.model);
  if(session.permission_mode==='bypass')args.push('--dangerously-skip-permissions');
  if(launch.mode)args.push('--mode',launch.mode);
  if(launch.agent)args.push('--agent',launch.agent);
  if(launch.sandbox)args.push('--sandbox');
  for(const dir of launch.directories)args.push('--add-dir',dir);
  if(launch.schema)args.push('--json-schema',launch.schema);
  return args;
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
export const safeAgyError=(value:unknown)=>String(value instanceof Error?value.message:value||'Antigravity 执行失败')
  .replace(/\b(sk-[\w-]{12,}|AIza[\w-]{20,}|Bearer\s+[^\s"']+)/gi,'[已隐藏凭据]')
  .replace(/((?:api[_-]?key|access_token|refresh_token|password|secret)\s*[=:]\s*)[^\s,;]+/gi,'$1[已隐藏]').slice(-3000);
function pathCandidates(binary:string):string[]{
  return (process.env.PATH||'').split(delimiter).filter(Boolean).map(dir=>join(dir,binary));
}
function binarySignature(path:string):string {
  const resolved=realpathSync(path),s=statSync(resolved,{bigint:true});
  return [resolved,String(s.dev),String(s.ino),String(s.size),String(s.mtimeNs),String(s.ctimeNs)].join(':');
}
export function agyExecutable(config?:Config):string|null {
  const explicit=(config as Config & {agyExecutable?:string})?.agyExecutable;
  const candidates=explicit?[explicit]:[join(homedir(),'.local/bin/agy'),'/opt/homebrew/bin/agy','/usr/local/bin/agy',...pathCandidates('agy')];
  const found=candidates.find(existsSync);return found?realpathSync(found):null;
}
export const parseAgyModels=parseAccountModels;
export async function probeAgy(config:Config,models=false):Promise<AgyStatus & {efforts:string[]}> {
  const executable=agyExecutable(config),base={installed:!!executable,executable,version:null,protocolReady:false,
    authentication:'not_checked' as const,models:[] as AgyModel[],efforts:[] as string[],
    capabilities:{streamJson:false,nativeResume:false,images:false as const,fileRewind:false as const,hookBridge:'unverified' as const}};
  if(!executable)return {...base,reason:'Mac 尚未安装官方 agy。请先运行项目内的 install-agy 脚本。'};
  try{
    const opts={encoding:'utf8' as const,timeout:12000,maxBuffer:1024*1024};
    const version=(await runFile(executable,['--version'],opts)).stdout.trim();
    const helpResult=await runFile(executable,['--help'],opts);
    // agy 1.2.16 writes its successful help output to stderr, not stdout.
    const help=helpResult.stdout+'\n'+helpResult.stderr;
    const ready=help.includes('--input-format')&&help.includes('stream-json')&&help.includes('--conversation');
    const effortLine=help.split('\n').find(l=>l.includes('--effort'))||'';
    const efforts=['low','medium','high','xhigh','max'].filter(e=>new RegExp('(?:[|(,/\\s])'+e+'(?:[|),/\\s])').test(effortLine));
    let found:AgyModel[]=[];
    if(models)try{found=parseAgyModels((await runFile(executable,['models'],opts)).stdout);}catch{}
    const [imagesVerified,historyVerified]=ready?await Promise.all([agyAttachmentCompatibility.isVerified(config,executable),agyHistoryCompatibility.isVerified(config,executable)]):[false,false];
    return {...base,version,protocolReady:ready,efforts:efforts.length?efforts:['low','medium','high'],models:found,
      capabilities:{...base.capabilities,streamJson:ready,nativeResume:ready,images:ready&&imagesVerified,fileRewind:ready&&historyVerified,attachments:ready},
      compatibility:{history:agyHistoryCompatibility.status(config).state,attachments:agyAttachmentCompatibility.status(config).state},
      ...(!ready?{reason:'当前 agy 不支持所需的原生流协议，请更新 CLI。'}:{})};
  }catch(e){return {...base,reason:safeAgyError(e)};}
}

export class AgyJsonLines {
  private decoder=new StringDecoder('utf8');private buffer='';private failed=false;
  constructor(private record:(value:any)=>void,private error:(e:Error)=>void,private maxBytes=4*1024*1024){}
  push(chunk:Buffer):void {
    if(this.failed)return;this.buffer+=this.decoder.write(chunk);
    if(Buffer.byteLength(this.buffer)>this.maxBytes){this.fail('原生事件超过大小限制，已停止读取');return;}
    let index:number;
    while((index=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,index).trim();this.buffer=this.buffer.slice(index+1);if(!line)continue;
      try{const value=JSON.parse(line);if(!value||typeof value!=='object'||Array.isArray(value))throw Error();this.record(value);}catch{this.fail('agy 返回了无效的 JSON 事件；不会重发任务');return;}}
  }
  end():void{this.buffer+=this.decoder.end();if(this.buffer.trim())this.push(Buffer.from('\n'));}
  private fail(message:string){if(this.failed)return;this.failed=true;this.error(Error(message));}
}
export interface AgyDriverContext {
  config:Config;session:AgySession;cwd:string;attachmentDirectory?:string;account?:{id:string;home:string};
  modelControl?:()=>Promise<AgyModelControl>;invalidateModelControl?:()=>void;
  onEvent:(event:any)=>void;onExit:(error?:Error)=>void;onNotice:(text:string)=>void;
  onHook:(input:AgyHookInput,signal:AbortSignal)=>Promise<AgyHookDecision>;
}
export interface AgyDriver {
  readonly resultScope?:'conversation';
  ready:Promise<{version:string;efforts:string[];effectiveEffort?:string;nativeId?:string}>;readonly alive:boolean;
  executableChanged?():boolean;
  verifyImageTransport?():Promise<void>;
  send(message:string):void;
  interrupt():Promise<{confirmed:boolean}>;
  close():Promise<void>;
}
export type AgyDriverFactory=(context:AgyDriverContext)=>AgyDriver;
const ISOLATED_DRIVER=Symbol('pa.agy.isolatedDriver');
export class NativeAgyDriver implements AgyDriver {
  readonly resultScope='conversation' as const;
  ready:Promise<{version:string;efforts:string[];effectiveEffort?:string;nativeId?:string}>;
  private child?:ChildProcessWithoutNullStreams;private bridge?:AgyHookBridge;
  private closing=false;private failed=false;private exited=false;private ownershipUnconfirmed=false;private pid?:number;
  private stderr='';private stopPromise?:Promise<{confirmed:boolean}>;private rejectInitialization?:(error:Error)=>void;
  private initialized=false;private startedExecutable='';private startedSignature='';private readonly isolatedProbe:boolean;
  static async verifyInstalledAttachments(config:Config):Promise<AgyAttachmentIdentity>{
    for(let attempt=0;attempt<2;attempt++){
      const executable=agyExecutable(config);if(!executable)throw Error('官方 agy 未安装');
      try{
        return await agyAttachmentCompatibility.ensure(config,executable,()=>probeAgyAttachmentCompatibility(
          config,executable,c=>this.openIsolated(c),c=>NativeAgyHistoryClient[openIsolatedAgyHistorySymbol](c),
        ));
      }catch(error){if(!(error instanceof AgyAttachmentExecutableChanged)||attempt===1)throw error;}
    }
    throw new AgyAttachmentExecutableChanged();
  }
  // Private isolated factory for compatibility verification only; never an API/env bypass.
  private static openIsolated(ctx:AgyDriverContext):NativeAgyDriver {
    return new NativeAgyDriver(ctx,ISOLATED_DRIVER);
  }
  constructor(readonly ctx:AgyDriverContext,mode?:typeof ISOLATED_DRIVER){
    this.isolatedProbe=mode===ISOLATED_DRIVER;
    this.ready=this.start().catch(async error=>{if(!this.pid)this.exited=true;else await this.interrupt().catch(()=>{});await this.bridge?.close().catch(()=>{});throw error;});
  }
  executableChanged():boolean {
    if(this.isolatedProbe||!this.startedExecutable||!this.startedSignature)return false;
    try{const current=agyExecutable(this.ctx.config);return !current||current!==this.startedExecutable||binarySignature(current)!==this.startedSignature;}
    catch{return true;}
  }
  async verifyImageTransport():Promise<void>{
    if(this.isolatedProbe)return;
    const identity=await NativeAgyDriver.verifyInstalledAttachments(this.ctx.config);
    if(this.startedExecutable&&identity.executable!==this.startedExecutable)
      throw Error('agy 程序在会话启动后已升级，请重新发送；附件已保留，未发送文本降级任务');
    assertAgyAttachmentIdentity(this.ctx.config,identity);
  }
  get alive():boolean {
    if(this.ownershipUnconfirmed)return true;
    if(!this.pid)return !this.exited;
    if(process.platform==='win32')return !this.exited;
    try{process.kill(-this.pid,0);return true;}catch(e:any){return e.code!=='ESRCH';}
  }
  private async start():Promise<{version:string;efforts:string[];effectiveEffort?:string;nativeId?:string}> {
    const status=await probeAgy(this.ctx.config);
    if(!status.protocolReady||!status.executable){this.exited=true;throw Error(status.reason||'agy 不可用');}
    this.startedExecutable=realpathSync(status.executable);this.startedSignature=binarySignature(this.startedExecutable);
    let control=defaultAgyModelControl();
    if(this.ctx.session.model&&this.ctx.session.effort!=='auto'){if(this.ctx.modelControl)control=await this.ctx.modelControl();else{const cache=new AgyModelControlCache();try{control=await cache.get(status.executable,this.ctx.session.model,this.ctx.account?.home||homedir());}finally{await cache.close();}}}
    const effective=agyEffectiveEffort(this.ctx.session.model,this.ctx.session.effort,control);
    if(effective.adjusted)this.ctx.onNotice(control.state==='default'?'未指定具体型号，本轮采用原生模型与推理设置。':control.adjustable?'已保存的推理档位与具体型号不一致，本轮遵循所选型号的原生设置。':'该型号的推理由模型自身控制，本轮不附加 --effort 参数。');
    if(this.closing){this.exited=true;throw Error('会话已关闭');}
    const args=agyLaunchArguments(this.ctx.session,control);
    if(this.ctx.attachmentDirectory)args.push('--add-dir',this.ctx.attachmentDirectory);
    const env=networkEnvironment({...process.env,NO_COLOR:'1',...(this.ctx.account?{HOME:this.ctx.account.home,SSH_CONNECTION:'pi-anywhere-account-isolation'}:{})});
    // Observe native Stop/fullyIdle in every mode. Only confirm mode waits for
    // the phone; other modes retain agy's own original permission semantics.
    installAgyHooks(this.ctx.config,this.ctx.account?.home||homedir());
    this.bridge=new AgyHookBridge(async(input,signal)=>{
      const decision=await this.ctx.onHook(input,signal);
      if(input.kind==='PreInvocation'&&decision.fatalError){
        // Some native hooks treat a nonzero exit as advisory. Stop this exact
        // worker while it is still waiting; never continue a text-only task.
        const error=Error(safeAgyError(decision.fatalError));this.failed=true;this.closing=true;this.ctx.onNotice(error.message);
        // Keep this native Hook pending until the supervised process exits.
        // Closing IPC first lets a best-effort Hook fall through without images.
        this.signal('SIGTERM');let gone=await this.waitGone(7000);
        if(!gone){this.signal('SIGKILL');gone=await this.waitGone(1500);}
        if(!gone)this.ownershipUnconfirmed=true;
        await this.bridge?.close();this.ctx.onExit(error);
      }
      return decision;
    });await this.bridge.ready;
    Object.assign(env,{PI_ANYWHERE_AGY_SOCKET:this.bridge.path,PI_ANYWHERE_AGY_TOKEN:this.bridge.token});
    if(this.closing){await this.bridge?.close();this.exited=true;throw Error('会话已关闭');}
    const child=spawn(process.execPath,[join(this.ctx.config.root,'scripts/agy-worker.mjs'),status.executable,...args],{cwd:this.ctx.cwd,env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
    this.child=child;this.pid=child.pid;
    let resolveInitialization!:(event:any)=>void;
    const initialization=new Promise<any>((resolve,reject)=>{resolveInitialization=resolve;this.rejectInitialization=reject;});
    void initialization.catch(()=>{}); // Startup can fail before the spawn listener settles.
    const initMs=(this.ctx.config as Config&{agyInitializationMs?:number}).agyInitializationMs??45000;
    const initTimer=setTimeout(()=>this.rejectInitialization?.(Error('原生会话初始化超时；新消息尚未发送，可稍后重试')),initMs);
    const parser=new AgyJsonLines(event=>{
      if(!this.initialized){
        if(event.event==='init'){
          const id=event.conversation_id;
          if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,160}$/.test(id)||this.ctx.session.native_id&&id!==this.ctx.session.native_id){this.rejectInitialization?.(Error('原生会话身份不匹配；新消息尚未发送，原历史已保留'));return;}
          if(this.ctx.session.model&&typeof event.init?.model==='string'&&event.init.model!==this.ctx.session.model){this.rejectInitialization?.(Error('原生实际型号与所选型号不一致；新消息尚未发送'));return;}
          this.initialized=true;this.ctx.onEvent(event);resolveInitialization(event);return;
        }
        if(event.event==='result'){const r=event.result||{};this.rejectInitialization?.(Error(safeAgyError(r.error?.message||r.error||r.response||'原生会话未完成初始化，新消息尚未发送')));return;}
        if(event.event==='step_update')this.rejectInitialization?.(Error('原生身份确认前出现执行事件；新消息尚未发送'));
        return;
      }
      this.ctx.onEvent(event);
    },error=>{this.rejectInitialization?.(error);this.protocolFailure(error);});
    child.stdout.on('data',chunk=>parser.push(chunk));child.stdout.on('end',()=>parser.end());
    child.stderr.setEncoding('utf8');child.stderr.on('data',(data:string)=>{this.stderr=(this.stderr+data).slice(-16000);if(/invalid model selection|--effort is not supported/i.test(data))this.ctx.invalidateModelControl?.();
      // Diagnostics are notices, never assistant prose. Permission denials must
      // remain visible even when the native terminal result says SUCCESS.
      if(/soft.denied|permission|authentication required|unauthenticated/i.test(data))this.ctx.onNotice(safeAgyError(data));});
    child.stdin.on('error',error=>{if(!this.closing)this.protocolFailure(error);});
    child.on('error',error=>{this.exited=true;this.rejectInitialization?.(error);if(!this.closing)this.ctx.onExit(error);});
    child.on('close',(code,signal)=>{this.exited=true;this.ownershipUnconfirmed=code===125||signal==='SIGKILL';void this.bridge?.close();
      const error=Error(safeAgyError(this.stderr||`agy 进程已退出（${signal||code}）；没有自动重发任务`));this.rejectInitialization?.(error);
      if(!this.closing)this.ctx.onExit(error);});
    let nativeId:string;
    try{await new Promise<void>((resolve,reject)=>{child.once('spawn',()=>resolve());child.once('error',reject);});nativeId=(await initialization).conversation_id;}
    finally{clearTimeout(initTimer);this.rejectInitialization=undefined;}
    if(this.closing||!this.alive)throw Error('原生执行器在发送前已关闭；新消息尚未发送');
    return {version:status.version||'',efforts:control.available,effectiveEffort:effective.effective,nativeId};
  }
  send(message:string):void {
    if(!this.initialized||!this.child||!this.alive||this.closing||this.failed||this.child.stdin.destroyed)throw Error('agy 尚未完成原生身份校验或进程不可用，未派发消息');
    this.child.stdin.write(JSON.stringify({event:'user',message:{content:message}})+'\n');
  }
  private protocolFailure(error:Error):void {
    if(this.failed)return;this.failed=true;
    this.ctx.onNotice(error.message);
    void this.interrupt().then(()=>this.ctx.onExit(error)).catch(()=>this.ctx.onExit(error));
  }
  private signal(signal:NodeJS.Signals):void {
    if(!this.pid||this.exited||!this.alive)return;
    try{if(process.platform==='win32')this.child?.kill(signal);else process.kill(-this.pid,signal);}catch(e:any){if(e.code!=='ESRCH')throw e;}
  }
  private async waitGone(ms:number):Promise<boolean>{const end=Date.now()+ms;while(this.alive&&Date.now()<end)await sleep(50);return !this.alive;}
  interrupt():Promise<{confirmed:boolean}>{
    return this.stopPromise??=(async()=>{this.closing=true;this.rejectInitialization?.(Error('原生执行器已请求停止；新消息没有自动重发'));await this.bridge?.close();
      this.signal('SIGINT');if(await this.waitGone(3500))return {confirmed:true};
      this.signal('SIGTERM');if(await this.waitGone(2500))return {confirmed:true};
      this.signal('SIGKILL');return {confirmed:await this.waitGone(1500)};
    })();
  }
  async close():Promise<void>{
    this.closing=true;this.rejectInitialization?.(Error('原生执行器已关闭；新消息没有自动重发'));
    await this.ready.catch(()=>{});
    this.child?.stdin.end();await this.bridge?.close();
    if(await this.waitGone(2000))return;
    const result=await this.interrupt();if(!result.confirmed)throw Error('agy 进程组退出未确认');
  }
}
