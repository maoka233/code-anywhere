import {networkEnvironment} from './network.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Config } from './config.js';
import {compactionAcknowledgementMs,compactionAckDelay,type AckBudget} from './rpc-acknowledgement.js';
/** Only LF delimits RPC records. Unicode U+2028/U+2029 are legal JSON string content. */
export class JsonlDecoder {
  decoder=new StringDecoder('utf8'); buffer='';
  constructor(private onRecord:(r:any)=>void,private onError:(e:Error)=>void,private maxBytes=16*1024*1024){}
  push(chunk:Buffer){
    this.buffer+=this.decoder.write(chunk);
    if(Buffer.byteLength(this.buffer)>this.maxBytes){this.buffer='';this.onError(new Error('Pi RPC record exceeds bounded 16 MiB limit'));return;}
    let i:number;while((i=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,i).replace(/\r$/,'');this.buffer=this.buffer.slice(i+1);if(!line.trim())continue;try{const r=JSON.parse(line);if(!r||typeof r.type!=='string')throw Error('Missing event type');this.onRecord(r);}catch(e){this.onError(new Error('Invalid Pi RPC JSONL record'));}}
  }
}
export interface RpcLike extends EventEmitter { request(type:string,args?:Record<string,any>,timeoutMs?:number):Promise<any>; send(payload:Record<string,any>):void; close():Promise<void>; alive:boolean; pid?:number }
export class PiRpc extends EventEmitter implements RpcLike {
  child:ChildProcessWithoutNullStreams; alive=true; pid?:number;
  pending=new Map<string,AckBudget&{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>;expire:()=>void}>();
  private compactionBudgetMs:number;
  stderr='';
  closing:Promise<void>|null=null;
  constructor(config:Config,cwd:string,sessionPath:string,provider:string,model:string,thinking:string){
    super();this.compactionBudgetMs=compactionAcknowledgementMs(config);
    const args=[config.piCli,'--mode','rpc','--offline','--approve','--session',sessionPath,'--extension',join(config.root,'scripts/pi-compaction-extension.mjs'),'--extension',join(config.root,'scripts/pi-answer-only-extension.mjs'),'--extension',join(config.root,'scripts/pi-task-limits-extension.mjs'),'--extension',join(config.root,'scripts/pi-model-continuity.mjs')];
    if(provider)args.push('--provider',provider);if(model)args.push('--model',model);if(thinking)args.push('--thinking',thinking);
    this.child=spawn(process.execPath,[join(config.root,'scripts/pi-worker.mjs'),...args],{cwd,env:networkEnvironment({...process.env,PI_CODING_AGENT_DIR:config.agentDir,PI_SKIP_VERSION_CHECK:'1',NO_COLOR:'1'}),stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
    this.pid=this.child.pid;
    const decoder=new JsonlDecoder(r=>this.handle(r),e=>{this.emit('fault',e);void this.close();});
    this.child.stdout.on('data',c=>decoder.push(c));
    this.child.stderr.on('data',c=>{this.stderr=(this.stderr+c.toString()).slice(-4000);});
    this.child.stdin.on('error',()=>{});
    this.child.on('error',e=>this.exit(e));
    this.child.on('exit',(code,signal)=>this.exit(new Error(`Pi process exited (${signal||code}). Inspect session before continuing.`)));
  }
  private handle(r:any){
    if(r.type==='extension_ui_request'&&r.method==='setStatus'&&['pa_context_prepared','pa_provider_request'].includes(r.statusKey)){
      try{const e=JSON.parse(r.statusText);
        if(e.type==='pa_context_prepared'&&r.statusKey===e.type&&Number.isSafeInteger(e.removedThinking)&&e.removedThinking>=0&&Number.isSafeInteger(e.affectedMessages))this.emit('event',{type:e.type,version:1,removedThinking:e.removedThinking,affectedMessages:e.affectedMessages});
        if(e.type==='pa_provider_request'&&r.statusKey===e.type&&['sending','responded'].includes(e.state)&&['provider','model','api'].every(k=>typeof e[k]==='string'&&e[k].length<=200)&&Number.isFinite(e.at))this.emit('event',{type:e.type,state:e.state,provider:e.provider,model:e.model,api:e.api,at:e.at,...(Number.isInteger(e.status)&&e.status>=100&&e.status<=599?{status:e.status}:{})});
      }catch{}return;
    }
    if(r.type==='extension_ui_request'&&r.method==='setStatus'&&r.statusKey==='pa_tool_deadline'){
      try{const e=JSON.parse(r.statusText);if(e.type==='pa_tool_deadline'&&typeof e.toolCallId==='string'&&Number.isFinite(e.timeoutSeconds)&&e.timeoutSeconds>0)this.emit('event',e);}catch{}return;
    }
    if(r.type==='extension_ui_request'&&r.method==='setStatus'&&['pa_compaction_progress','pa_compaction_failure'].includes(r.statusKey)){
      let event:any;try{event=JSON.parse(r.statusText);}catch{return;}
      if(event.type!==r.statusKey)return;
      if(event.type==='pa_compaction_failure')this.emit('event',{type:'compaction_end',reason:event.reason,aborted:false,willRetry:false,errorMessage:event.error});
      this.emit('event',event);
      if(event.type==='pa_compaction_failure'&&event.reason!=='manual')void this.close();
      return;
    }
    if(r.type==='response'&&r.id){const p=this.pending.get(r.id);if(p){clearTimeout(p.timer);this.pending.delete(r.id);r.success?p.resolve(r.data):p.reject(new Error(String(r.error||`Pi rejected ${r.command}`)));}return;}
    if(r.type==='compaction_start'||r.type==='compaction_end')for(const p of this.pending.values()){
      const delay=compactionAckDelay(p,r,Date.now(),this.compactionBudgetMs);
      if(delay!==undefined){clearTimeout(p.timer);p.timer=setTimeout(p.expire,delay);}
    }
    this.emit('event',r);
  }
  private exit(error:Error){if(!this.alive)return;this.alive=false;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.emit('exit',error);}
  send(payload:Record<string,any>){if(!this.alive||this.child.stdin.destroyed)throw Error('Pi is not running');this.child.stdin.write(JSON.stringify(payload)+'\n');}
  request(type:string,args:Record<string,any>={},timeoutMs=30000):Promise<any>{
    const id=randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`Pi ${type} acknowledgement timed out; outcome is uncertain, not automatically retried.`));},timeoutMs);this.pending.set(id,{resolve,reject,timer,type,baseMs:timeoutMs,createdAt:Date.now(),expire:()=>{this.pending.delete(id);reject(new Error(`Pi ${type} acknowledgement timed out after its active preflight phase; outcome is uncertain, not automatically retried.`));}});try{this.send({id,type,...args});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}});
  }
  close():Promise<void>{
    if(this.closing)return this.closing;
    this.closing=(async()=>{if(!this.alive)return;const pid=this.pid;const exited=new Promise<void>(r=>this.child.once('exit',()=>r()));
      try{if(pid&&process.platform!=='win32')process.kill(-pid,'SIGTERM');else this.child.kill('SIGTERM');}catch{}
      await Promise.race([exited,new Promise<void>(r=>setTimeout(r,1000))]);
      if(this.alive){try{if(pid&&process.platform!=='win32')process.kill(-pid,'SIGKILL');else this.child.kill('SIGKILL');}catch{}await Promise.race([exited,new Promise<void>(r=>setTimeout(r,1000))]);}
    })();return this.closing;
  }
}
