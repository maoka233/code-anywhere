import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';import {mkdirSync,readFileSync,existsSync,readdirSync} from 'node:fs';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import type {SpawnOptions,SpawnedProcess} from '@anthropic-ai/claude-agent-sdk';import type {Config} from './config.js';
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
/** One supervisor per SDK query. Reader completion is not process completion. */
export class ClaudeProcessOwner {
 child?:ChildProcessWithoutNullStreams;readonly receipt:string;private stopPromise?:Promise<void>;private failedSpawn=false;private started=false;
 constructor(private config:Config,session:string){const dir=join(config.dataDir,'claude-processes');mkdirSync(dir,{recursive:true,mode:0o700});this.receipt=join(dir,session+'-'+randomUUID()+'.json');}
 spawn=(options:SpawnOptions):SpawnedProcess=>{
  if(this.started)throw Error('同一 Claude 驱动不能启动第二个原生进程');this.started=true;
  const child=spawn(process.execPath,[join(this.config.root,'scripts/native-process-worker.mjs'),'--receipt',this.receipt,options.command,...options.args],{cwd:options.cwd,env:options.env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});this.child=child;
  child.stderr.resume();child.on('error',()=>{if(!child.pid)this.failedSpawn=true;});
  const cancel=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');};options.signal.addEventListener('abort',cancel,{once:true});child.once('exit',()=>options.signal.removeEventListener('abort',cancel));if(options.signal.aborted)cancel();
  // SDK transport force-close signals enter the supervisor's bounded cleanup,
  // rather than killing that supervisor before its children have exited.
  return {stdin:child.stdin,stdout:child.stdout,get killed(){return child.killed;},get exitCode(){return child.exitCode;},get signalCode(){return child.signalCode;},kill:()=>child.kill('SIGTERM'),on:child.on.bind(child),once:child.once.bind(child),off:child.off.bind(child)};
 };
 get alive():boolean {return !!this.child&&!this.failedSpawn&&this.child.exitCode===null&&this.child.signalCode===null;}
 get confirmed():boolean {if(!this.started||this.failedSpawn)return true;try{const value=JSON.parse(readFileSync(this.receipt,'utf8'));return !this.alive&&value.contract==='native-process-v1'&&value.wrapperPid===this.child?.pid&&value.state==='closed'&&Array.isArray(value.remaining)&&!value.remaining.length;}catch{return false;}}
 async close():Promise<void>{
  if(this.confirmed)return;return this.stopPromise??=(async()=>{
   this.child?.stdin.end();if(this.alive)this.child!.kill('SIGTERM');
   for(let i=0;i<160;i++){if(this.confirmed)return;if(!this.alive&&existsSync(this.receipt))break;await sleep(50);}
   throw Error('Claude 进程或其子进程退出尚未确认；会话保持锁定，不会启动第二个执行者');
  })().catch(error=>{this.stopPromise=undefined;throw error;});
 }
}

/** Only complete supervisor receipts can retire old per-process task flags.
 * Unmanaged legacy work and missing/malformed receipts stay unresolved. */
export function claudePriorProcesses(config:Config,session:string):'none'|'closed'|'unconfirmed'{
 const dir=join(config.dataDir,'claude-processes');if(!existsSync(dir))return 'none';
 const files=readdirSync(dir).filter(name=>name.startsWith(session+'-')&&name.endsWith('.json'));if(!files.length)return 'none';
 for(const file of files){try{const r=JSON.parse(readFileSync(join(dir,file),'utf8'));if(r.contract!=='native-process-v1'||r.state!=='closed'||!Array.isArray(r.remaining)||r.remaining.length)return 'unconfirmed';}catch{return 'unconfirmed';}}
 return 'closed';
}
