import {ClaudeProcessOwner} from './claude-process.js';
import {ClaudeBashWatch} from './claude-background.js';
import {networkEnvironment} from './network.js';
import {query,type Query,type Options,type SDKUserMessage,type PermissionResult} from '@anthropic-ai/claude-agent-sdk';
import {homedir} from 'node:os';
import {normalizeNativeModels,nativeEffort,isEffort,effortUnavailable,resolvedModelInfo,type EffortChoice} from '../shared/claude-native-settings.js';
import {delimiter,join} from 'node:path';
import {existsSync,realpathSync} from 'node:fs';
export function claudeExecutable(config?:Config):string|null {
 const explicit=(config as Config & {claudeExecutable?:string})?.claudeExecutable;
 const pathBins=(process.env.PATH||'').split(delimiter).filter(Boolean).map(dir=>join(dir,'claude'));
 const candidates=explicit?[explicit]:[join(homedir(),'.local/bin/claude'),join(homedir(),'.claude/local/claude'),'/opt/homebrew/bin/claude','/usr/local/bin/claude',...pathBins];
 const found=candidates.find(existsSync);return found?realpathSync(found):null;
}
const normalizeCommands=(items:any[])=>(Array.isArray(items)?items:[]).map((c:any)=>typeof c==='string'?{name:c.replace(/^\//,''),description:''}:{...c,name:String(c?.name||'').replace(/^\//,''),...(Array.isArray(c?.aliases)?{aliases:c.aliases.map((a:any)=>String(a||'').replace(/^\//,''))}:{})}).filter(c=>c.name);
import type {ClaudeFileRewind} from '../shared/claude-history.js';
import type {ChatSession,ChatMetadata} from '../shared/claude-chat.js';
import type {Config} from './config.js';
import {ClaudeConnections,launchSettings} from './claude-connections.js';
export interface DriverContext {
 config:Config;session:ChatSession;cwd:string;
 onMessage:(m:any)=>void;onExit:(e?:Error)=>void;
 onPermission:(tool:string,input:Record<string,any>,options:any)=>Promise<any>;
 onNotice:(text:string)=>void;
}
export interface ChatDriver {
 ready:Promise<ChatMetadata>;send(message:string|any[],id:string):void;setEffort?(value:EffortChoice):Promise<void>;
 interrupt():Promise<unknown>;close():Promise<void>;
 info(kind:'mcp'|'context'|'commands'):Promise<any>;
 stopTask(id:string):Promise<void>;rewindFiles?(id:string,dryRun:boolean):Promise<ClaudeFileRewind>;alive:boolean;
}
export type DriverFactory=(ctx:DriverContext)=>ChatDriver;
class InputQueue implements AsyncIterable<SDKUserMessage> {
 items:SDKUserMessage[]=[];waiter:((value:IteratorResult<SDKUserMessage>)=>void)|null=null;ended=false;
 push(value:SDKUserMessage){if(this.ended)throw Error('Claude input is closed');if(this.waiter){const r=this.waiter;this.waiter=null;r({value,done:false});}else this.items.push(value);}
 end(){this.ended=true;this.items=[];this.waiter?.({value:undefined,done:true});this.waiter=null;}
 [Symbol.asyncIterator](){return {next:():Promise<IteratorResult<SDKUserMessage>>=>this.items.length?Promise.resolve({value:this.items.shift()!,done:false}):this.ended?Promise.resolve({value:undefined,done:true}):new Promise(r=>{this.waiter=r;})};}
}
export async function bounded<T>(work:Promise<T>,ms:number,label:string):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([work,new Promise<T>((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' 超时；不会自动重发指令')),ms);})]);}finally{clearTimeout(timer);}
}
/** Official SDK controls the installed Claude CLI. No terminal, ANSI parser or custom agent loop. */
export class ClaudeSdkDriver implements ChatDriver {
 q!:Query;input=new InputQueue();private readerEnded=false;private owner:ClaudeProcessOwner;private bashWatch:ClaudeBashWatch;private watchTimer?:ReturnType<typeof setInterval>;private closingPromise?:Promise<void>;ready:Promise<ChatMetadata>;reader:Promise<void>=Promise.resolve();closing=false;abort=new AbortController();
 constructor(public ctx:DriverContext,testOptions:Partial<Options>={}){
  this.owner=new ClaudeProcessOwner(ctx.config,ctx.session.id);this.bashWatch=new ClaudeBashWatch(id=>this.stopTask(id),ctx.onNotice);
  this.ready=this.start(testOptions).catch(async error=>{if(!this.q)this.readerEnded=true;this.input.end();this.q?.close();this.abort.abort();this.bashWatch.close();clearInterval(this.watchTimer);await this.owner.close();throw error;});
 }
 get alive():boolean{return this.owner.child?this.owner.alive||!this.owner.confirmed:!this.readerEnded;}
 private async start(testOptions:Partial<Options>):Promise<ChatMetadata>{
  const ctx=this.ctx;
  const profile=new ClaudeConnections(ctx.config).get(ctx.session.profile_id);
  const selectedModel=ctx.session.model||profile.model||'sonnet';
  if(this.closing)throw Error('会话已经关闭');
  const settings=launchSettings(profile,selectedModel);
  const networkSettings=Object.fromEntries(Object.entries(networkEnvironment({})).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
  settings.env={...settings.env,...networkSettings};
  const executable=claudeExecutable(ctx.config);
  if(!executable)throw Error('Mac 上没有可用的 Claude Code CLI');
  const options:Options={
   cwd:ctx.cwd,pathToClaudeCodeExecutable:executable,
   systemPrompt:{type:'preset',preset:'claude_code'},settingSources:['user','project','local'],
   enableFileCheckpointing:true,extraArgs:{'replay-user-messages':null},
   includePartialMessages:true,permissionMode:ctx.session.permission_mode,
   allowDangerouslySkipPermissions:ctx.session.permission_mode==='bypassPermissions',
   ...(ctx.session.native_id?{resume:ctx.session.native_id}:{}),
   model:selectedModel,
   effort:nativeEffort(isEffort(ctx.session.effort)?ctx.session.effort:'high'),
   settings:{...settings,ultracode:ctx.session.effort==='ultracode'},env:networkEnvironment({...process.env,...settings.env,CLAUDE_CODE_EFFORT_LEVEL:'',DISABLE_AUTOUPDATER:'1'}),abortController:this.abort,
   spawnClaudeCodeProcess:this.owner.spawn,
   hooks:{PreToolUse:[{matcher:'Bash',hooks:[async input=>this.bashWatch.pre(input)]}],Stop:[{hooks:[async info=>{if(!info.agent_id)ctx.onMessage({type:'pa_settings_observed',effort:info.effort?.level,permissionMode:info.permission_mode});return {}; }]}]},
   canUseTool:(tool,input,opts)=>ctx.onPermission(tool,input,opts) as Promise<PermissionResult>,
   onElicitation:async(request,opts)=>ctx.onPermission('MCP: '+request.serverName,{...request},{...opts,elicitation:true}),
   onUserDialog:async(request)=>{ctx.onNotice('原生命令要求 '+request.dialogKind+' 对话框，当前聊天界面暂不支持，已取消该对话框。请使用功能面板中已经适配的操作。');return {behavior:'cancelled'};},
   ...testOptions
  };
  const q=query({prompt:this.input,options});this.q=q;
  this.watchTimer=setInterval(()=>void this.bashWatch.tick().catch(()=>{}),1000);this.watchTimer.unref();
  this.reader=(async()=>{let failure:Error|undefined;try{for await(const message of q){this.bashWatch.observe(message);ctx.onMessage(message);}}catch(e){failure=e instanceof Error?e:Error(String(e));}finally{this.readerEnded=true;this.bashWatch.close();clearInterval(this.watchTimer);if(!this.closing){try{await this.owner.close();}catch(e){failure=e as Error;}ctx.onExit(failure||new Error('Claude 进程已退出；请检查已保存记录后继续。'));}}})();
  const init=await bounded(this.q.initializationResult(),30000,'Claude 初始化');
  ctx.onMessage({type:'pa_process_started'});
  const models=normalizeNativeModels(init.models||[],selectedModel);
  // Validate the selected mode through the official control channel: a CLI
  // refusal (policy, account or model) is an error, not a saved fake selection.
  await bounded(q.setPermissionMode(ctx.session.permission_mode),15000,'Claude 权限模式');
  const selection=isEffort(ctx.session.effort)?ctx.session.effort:'high';
  const unsupported=effortUnavailable(models,selectedModel,selection);
  if(unsupported&&selection!=='high')throw Error(unsupported);
  let settingsWarning:string|undefined;
  if(selection==='high'&&resolvedModelInfo(models,selectedModel)?.supportsEffort===false){
   try{await this.setEffort(selection);}catch{settingsWarning='当前模型不支持独立推理档位，已按模型原生设置运行。';}
  }else{
   await this.setEffort(selection);
  }
  return {commands:normalizeCommands(init.commands||[]),models,mcp:[],skills:[],tools:[],model:selectedModel,permissionMode:ctx.session.permission_mode,effort:selection,settingsAcknowledged:true,...(settingsWarning?{settingsWarning}:{})};
 }
 send(content:string|any[],id:string){if(!this.alive||this.closing)throw Error('Claude 进程不可用');this.input.push({type:'user',uuid:id as SDKUserMessage['uuid'],message:{role:'user',content},parent_tool_use_id:null});}
 setEffort(value:EffortChoice){return bounded(this.q.applyFlagSettings({effortLevel:nativeEffort(value),ultracode:value==='ultracode'}),15000,'Claude 推理设置');}
 interrupt(){return bounded(this.q.interrupt(),10000,'Claude 停止确认');}
 async close(){if(this.closingPromise)return this.closingPromise;this.closing=true;this.bashWatch.close();clearInterval(this.watchTimer);
  return this.closingPromise=(async()=>{this.input.end();this.q?.close();this.abort.abort();await this.owner.close();await bounded(this.reader,3000,'Claude 事件读取关闭');if(this.alive)throw Error('Claude 子进程退出未确认');})().catch(error=>{this.closingPromise=undefined;throw error;});
 }
 async info(kind:'mcp'|'context'|'commands'){
  const op=kind==='mcp'?this.q.mcpServerStatus():kind==='context'?this.q.getContextUsage():this.q.supportedCommands();return bounded<any>(op,15000,'Claude 状态读取');
 }
 rewindFiles(id:string,dryRun:boolean){return bounded(this.q.rewindFiles(id,{dryRun}),15000,'原生文件回退');}
 stopTask(id:string){return bounded(this.q.stopTask(id),10000,'后台任务停止确认');}
}
