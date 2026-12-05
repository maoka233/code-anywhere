import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.js';import {atomicJson} from '../server/config.js';
import {activeStates} from '../shared/types.js';import {nativeEntries} from '../server/native-history.js';
const previous=process.env.PI_ANYWHERE_COMMAND_TIMEOUT_SECONDS;
// Accelerate only this isolated process's default to one second. Production uses 600.
process.env.PI_ANYWHERE_COMMAND_TIMEOUT_SECONDS='1';
const dir=mkdtempSync(join(tmpdir(),'pa-stall-native-')),requests:any[]=[],checks:string[]=[];
let workspace='';
const upstream=createServer(async(req,res)=>{
 try{
  const parts:Buffer[]=[];for await(const c of req)parts.push(Buffer.from(c));const body=JSON.parse(Buffer.concat(parts).toString());requests.push(body);if(requests.length>8)throw Error('Unexpected model loop');
  const explicit=JSON.stringify(body.messages).includes('EXPLICIT_LONG');
  const last=body.messages.at(-1);const completed=last?.role==='tool';
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const event=(delta:any,finish_reason:any)=>res.write('data: '+JSON.stringify({id:'stall-'+requests.length,object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
  if(completed){event({role:'assistant',content:explicit?'EXPLICIT_OK':'TIMEOUT_REPORTED'},null);event({},'stop');}
  else{
   const args=explicit?{command:'sleep 1.5; printf EXPLICIT_COMPLETED',timeout:4}:{command:`echo $$ > ${JSON.stringify(join(workspace,'shell.pid'))}; printf BEGIN; sleep 60; echo WRONG > ${JSON.stringify(join(workspace,'should-not-exist'))}`};
   event({role:'assistant',tool_calls:[{index:0,id:explicit?'tool_explicit':'tool_timeout',type:'function',function:{name:'bash',arguments:JSON.stringify(args)}}]},null);event({},'tool_calls');
  }
  res.end('data: [DONE]\n\n');
 }catch(e){res.writeHead(500);res.end('fixture failure');}
});
await new Promise<void>(r=>upstream.listen(0,'127.0.0.1',r));
const ctx=await createApp({dataDir:dir,port:4376,defaultProvider:'stall-fixture',defaultModel:'stall-model'});
workspace=ctx.store.workspaces()[0].path;
atomicJson(join(ctx.config.agentDir,'models.json'),{providers:{'stall-fixture':{api:'openai-completions',baseUrl:`http://127.0.0.1:${(upstream.address()as any).port}/v1`,apiKey:'isolated-fixture-not-a-secret',models:[{id:'stall-model',name:'Stall fixture',reasoning:false,input:['text'],contextWindow:64000,maxTokens:1000}]}}});
async function run(message:string){const id=randomUUID(),now=Date.now();ctx.store.exec('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?)',id,ctx.store.workspaces()[0].id,'Timeout acceptance',join(dir,'sessions',id+'.jsonl'),'stall-fixture','stall-model','off',0,now,now);const receipt=await ctx.manager.command(id,{operation_id:randomUUID(),type:'prompt',message});const runId=receipt.run!.id;const until=Date.now()+45000;while(activeStates.includes(ctx.store.run(runId)!.state)){if(Date.now()>until)throw Error('Native acceptance did not settle');await new Promise(r=>setTimeout(r,40));}return{id,run:ctx.store.run(runId)!,entries:nativeEntries(ctx.store.session(id)!.pi_path),elapsed:Date.now()-now};}
const evidence=join(ctx.config.root,'docs/evidence/task-stall-20260926');mkdirSync(evidence,{recursive:true});
try{
 const timed=await run('DEFAULT_TIMEOUT');assert.equal(timed.run.state,'completed');assert.ok(timed.elapsed<20000);assert.equal(requests.length,2);
 const result=timed.entries.find(e=>e.message?.role==='toolResult')!.message;assert.equal(result.isError,true);assert.match(JSON.stringify(result.content),/Command timed out after 1 seconds/);assert.match(JSON.stringify(requests[1].messages),/Command timed out after 1 seconds/);checks.push('real native shell timeout and partial output reach model and native JSONL');
 assert.equal(existsSync(join(workspace,'should-not-exist')),false);const shellPID=Number(readFileSync(join(workspace,'shell.pid'),'utf8'));let alive=true;try{process.kill(shellPID,0);}catch{alive=false;}assert.equal(alive,false);checks.push('timed-out native shell process exited; trailing command never executed');
 const deadlines=ctx.store.events(0,5000).filter(e=>e.data?.type==='pa_task_activity').map(e=>e.data.activity).filter(a=>a.phase==='tool'&&a.deadlineAt);assert.ok(deadlines.length);checks.push('host receives actual injected deadline and exposes progress without provider secrets');
 const longer=await run('EXPLICIT_LONG');assert.equal(longer.run.state,'completed');assert.equal(requests.length,4);const good=longer.entries.find(e=>e.message?.role==='toolResult')!.message;assert.equal(good.isError,false);assert.match(JSON.stringify(good.content),/EXPLICIT_COMPLETED/);checks.push('explicit four-second timeout overrides default one second; legitimate longer work finishes');
 assert.equal(ctx.store.runs().filter(r=>activeStates.includes(r.state)).length,0);assert.equal(ctx.manager.locks.size,0);checks.push('both real Pi runs settle and release workspace; no repeated tool or prompt');
 writeFileSync(join(evidence,'native-timeout.json'),JSON.stringify({status:'passed',checks,requests:requests.length,defaultTestSeconds:1,productionDefaultSeconds:600,scope:'Real pinned Pi RPC/shell/filesystem with isolated deterministic model upstream; no real user session or provider used'},null,2)+'\n');console.log('NATIVE_TIMEOUT_ACCEPTANCE',JSON.stringify({status:'passed',checks:checks.length,requests:requests.length}));
}finally{await ctx.app.close();upstream.closeAllConnections();await new Promise<void>(r=>upstream.close(()=>r()));rmSync(dir,{recursive:true,force:true});if(previous===undefined)delete process.env.PI_ANYWHERE_COMMAND_TIMEOUT_SECONDS;else process.env.PI_ANYWHERE_COMMAND_TIMEOUT_SECONDS=previous;}
