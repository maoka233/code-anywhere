import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server/app.js';
import { newPairCode } from '../server/auth.js';
import type { RpcLike } from '../server/rpc.js';
export class FakeRpc extends EventEmitter implements RpcLike {
  alive=true;calls:{type:string;args:any}[]=[];queue={steering:[]as string[],followUp:[]as string[]};messages:any[]=[];provider='fixture';model='fixture-model';thinking='off';
  constructor(public path:string){super();}
  async request(type:string,args:any={}){this.calls.push({type,args});
    if(type==='get_state')return {sessionFile:this.path,model:{provider:this.provider,id:this.model,input:['text','image']},thinkingLevel:this.thinking,isStreaming:false};
    if(type==='get_available_models')return {models:[{id:this.model,provider:this.provider,name:'Fixture model',reasoning:true,input:['text']}]};
    if(type==='get_available_thinking_levels')return {levels:['off','low','high']};
    if(type==='set_model'){this.provider=args.provider;this.model=args.modelId;return {};}
    if(type==='set_thinking_level'){this.thinking=args.level;return {};}
    if(type==='prompt'){this.emit('event',{type:'agent_start'});this.message({role:'user',content:args.message,timestamp:Date.now()});}
    if(type==='steer'||type==='follow_up'){this.queue[type==='steer'?'steering':'followUp'].push(args.message);this.emit('event',{type:'queue_update',...this.queue});}
    if(type==='clear_queue'){const old=this.queue;this.queue={steering:[],followUp:[]};this.emit('event',{type:'queue_update',...this.queue});return old;}
    if(type==='abort')this.finish('aborted');
    return {};
  }
  message(m:any){this.messages.push(m);this.emit('event',{type:'message_start',message:m});this.emit('event',{type:'message_end',message:m});this.persist();}
  persist(){const rows=[{type:'session',id:'native',version:3,timestamp:new Date().toISOString(),cwd:join(this.path,'..')}];this.messages.forEach((m,i)=>rows.push({type:'message',id:'m'+i,parentId:i?'m'+(i-1):null,message:m}as any));writeFileSync(this.path,rows.map(x=>JSON.stringify(x)).join('\n')+'\n');}
  finish(reason='stop'){this.message({role:'assistant',content:[{type:'text',text:'Fixture completed'}],stopReason:reason,timestamp:Date.now()});this.emit('event',{type:'agent_end',messages:[],willRetry:false});this.emit('event',{type:'agent_settled'});}
  send(payload:any){this.calls.push({type:payload.type,args:payload});}
  async close(){if(!this.alive)return;this.alive=false;this.emit('exit',new Error('Fixture closed'));}
}
export async function fixture(){const dir=mkdtempSync(join(tmpdir(),'pa-test-'));const instances:FakeRpc[]=[];const ctx=await createApp({dataDir:dir,port:4317,defaultProvider:'fixture',defaultModel:'fixture-model'},(_c,_cwd,path)=>{const r=new FakeRpc(path);instances.push(r);return r;});await ctx.app.ready();const pair=newPairCode(ctx.store,ctx.config);const p=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4317'},payload:{code:pair.code,name:'test device'}});const cookie=p.cookies[0].name+'='+p.cookies[0].value;const headers={cookie,origin:'http://127.0.0.1:4317'};const ws=ctx.store.workspaces()[0];async function session(workspace_id=ws.id){const r=await ctx.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id}});if(r.statusCode!==200)throw Error(r.body);return r.json();}async function close(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}return {...ctx,dir,instances,headers,ws,session,close};}
export async function until(check:()=>boolean,timeout=3000){const start=Date.now();while(!check()){if(Date.now()-start>timeout)throw Error('condition timed out');await delay(10);}}
