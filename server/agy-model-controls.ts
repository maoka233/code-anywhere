import {spawn} from 'node:child_process';import {realpathSync,statSync} from 'node:fs';
const executableIdentity=(executable:string)=>{const resolved=realpathSync(executable),s=statSync(resolved,{bigint:true});return [resolved,String(s.dev),String(s.ino),String(s.size),String(s.mtimeNs),String(s.ctimeNs)].join(':');};
import {networkEnvironment} from './network.js';
import {parseAgyModelControl,defaultAgyModelControl,type AgyModelControl} from '../shared/agy-model-controls.js';
export type ModelControlReader=(executable:string,model:string,home:string,signal:AbortSignal)=>Promise<string>;
export type ModelResolutionReader=(executable:string,base:string,effort:string,home:string,signal:AbortSignal)=>Promise<string>;
const nativeModelCommand=(executable:string,model:string,home:string,signal:AbortSignal,query:'effort'|'model',effort?:string):Promise<string>=>new Promise((resolve,reject)=>{
 if(signal.aborted){reject(Error('模型能力检查已取消'));return;}
 const env=networkEnvironment({...process.env,HOME:home,SSH_CONNECTION:'pi-anywhere-model-controls',NO_COLOR:'1'});
 for(const key of ['AGY_CLI_CDE_AUTH_ACTION','GEMINI_API_KEY','GOOGLE_API_KEY','JETSKI_OAUTH_TOKEN','AGY_ADC_AUTH','GOOGLE_APPLICATION_CREDENTIALS','PI_ANYWHERE_AGY_TOKEN','PI_ANYWHERE_AGY_SOCKET'])delete env[key];
 // Official read-only command, never a stream user prompt or user's message.
 const child=spawn(executable,['-p','/'+query,'--model',model,...(effort?['--effort',effort]:[]),'--output-format','json'],{cwd:home,env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});let stdout='',done=false,aborted=false,killer:ReturnType<typeof setTimeout>|undefined;
 const kill=(s:NodeJS.Signals)=>{try{if(child.pid&&process.platform!=='win32')process.kill(-child.pid,s);else child.kill(s);}catch{}};
 const abort=()=>{if(done||aborted)return;aborted=true;kill('SIGTERM');killer=setTimeout(()=>kill('SIGKILL'),800);killer.unref();};
 const timeout=setTimeout(abort,20000);timeout.unref();signal.addEventListener('abort',abort,{once:true});
 const clean=()=>{done=true;clearTimeout(timeout);clearTimeout(killer);signal.removeEventListener('abort',abort);};
 child.stderr.resume();child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{stdout+=s;if(Buffer.byteLength(stdout)>512000)abort();});
 child.on('error',()=>{clean();reject(Error('无法启动原生模型能力检查'));});
 child.on('close',code=>{clean();if(aborted){reject(Error('原生模型能力检查超时或取消，尚未发送模型任务'));return;}if(code!==0){let reason='原生模型能力查询失败';try{const j=JSON.parse(stdout);if(/not recognized|unknown model/i.test(String(j.error)))reason='所选账号的原生目录尚不支持这个模型，请刷新模型或切换账号';else if(/not logged|sign in|authentication|eligible|verify/i.test(String(j.error)))reason='所选账号尚未通过原生认证或资格检查，请查看账号状态';else if(/TLS|EOF|timeout|network/i.test(String(j.error)))reason='模型能力查询网络暂时失败，请稍后重试';}catch{}reject(Error(reason+'；尚未发送模型任务'));return;}resolve(stdout);});
});
export const nativeModelControlReader:ModelControlReader=(exe,model,home,signal)=>nativeModelCommand(exe,model,home,signal,'effort');
export const nativeModelResolutionReader:ModelResolutionReader=(exe,base,effort,home,signal)=>nativeModelCommand(exe,base,home,signal,'model',effort);
/** Account HOME + exact executable metadata + model scoped cache. No negative
 * unsupported cache, credentials, provider prompts or public-network fallback. */
export class AgyModelControlCache {
 private values=new Map<string,{value:AgyModelControl;at:number}>();private pending=new Map<string,Promise<AgyModelControl>>();private aborts=new Set<AbortController>();private closed=false;
 reader:ModelControlReader=nativeModelControlReader;resolver:ModelResolutionReader=nativeModelResolutionReader;
 private resolutions=new Map<string,{id:string;at:number}>();private resolving=new Map<string,Promise<string>>();
 constructor(readonly now=Date.now){}
 async get(executable:string,model:string,home:string):Promise<AgyModelControl>{
  if(!model)return defaultAgyModelControl();if(!/^[a-zA-Z0-9_.:/-]{1,200}$/.test(model))throw Error('模型编号无效');if(this.closed)throw Error('模型能力检查已关闭');
  const exeKey=executableIdentity(executable),key=JSON.stringify([exeKey,home,model]),old=this.values.get(key);
  if(old&&this.now()-old.at<600000)return structuredClone(old.value);const inProgress=this.pending.get(key);if(inProgress)return inProgress.then(v=>structuredClone(v));
  if(this.pending.size>=8)throw Error('模型能力检查较多，请稍后重试');
  const controller=new AbortController();this.aborts.add(controller);const work=this.reader(executable,model,home,controller.signal).then(text=>{const value=parseAgyModelControl(text,model,this.now());if(this.closed)throw Error('模型能力检查已关闭');if(this.values.size>=250)this.values.delete(this.values.keys().next().value!);this.values.set(key,{value,at:this.now()});return value;}).finally(()=>{this.pending.delete(key);this.aborts.delete(controller);});
  this.pending.set(key,work);return work.then(v=>structuredClone(v));
 }
 async resolve(executable:string,model:string,effort:string,home:string):Promise<string>{
  const control=await this.get(executable,model,home);if(!control.adjustable||!control.available.includes(effort as any))throw Error('所选型号不支持这个推理档位');if(effort===control.current)return model;
  // Candidate only: native /model must prove the exact canonical result. Never
  // dispatch a constructed alias, nor infer capability from a display name.
  const suffix='-'+control.current;if(!control.current||!model.endsWith(suffix))throw Error('该型号没有可验证的强度变体，请直接选择完整型号');const base=model.slice(0,-suffix.length),expected=base+'-'+effort;
  const exeKey=executableIdentity(executable),key=JSON.stringify([exeKey,home,model,effort]),old=this.resolutions.get(key);if(old&&this.now()-old.at<600000)return old.id;const pending=this.resolving.get(key);if(pending)return pending;
  const controller=new AbortController();this.aborts.add(controller);const work=this.resolver(executable,base,effort,home,controller.signal).then(text=>{let j:any;try{j=JSON.parse(text);}catch{throw Error('原生型号解析没有返回有效结果');}if(j.num_turns!==0||Object.values(j.usage||{}).some(v=>typeof v==='number'&&v!==0)||j.status!=='SUCCESS'||j.command?.name!=='model'||j.command.data?.id!==expected||j.command.data?.effort!==effort)throw Error('原生型号与推理档位未通过一致性校验，设置没有改变');if(this.closed)throw Error('模型能力检查已关闭');const now=this.now();this.resolutions.set(key,{id:expected,at:now});if(this.resolutions.size>250)this.resolutions.delete(this.resolutions.keys().next().value!);const targetKey=JSON.stringify([exeKey,home,expected]);this.values.set(targetKey,{value:{...control,model:expected,current:effort,observedAt:now},at:now});return expected;}).finally(()=>{this.resolving.delete(key);this.aborts.delete(controller);});this.resolving.set(key,work);return work;
 }
 invalidate(model:string,home:string){for(const key of this.values.keys()){const parts=JSON.parse(key);if(parts[1]===home&&parts[2]===model)this.values.delete(key);}}
 async close(){this.closed=true;for(const c of this.aborts)c.abort();await Promise.allSettled([...this.pending.values(),...this.resolving.values()]);this.values.clear();this.resolutions.clear();}
}
