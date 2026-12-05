/** Opt-in real upstream acceptance. Writes only in an isolated temporary test workspace. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { readTranscript, textOf } from '../server/projection.js';
const base=loadConfig();const dataDir=mkdtempSync(join(tmpdir(),'pa-live-'));
mkdirSync(join(dataDir,'agent'));copyFileSync(join(base.agentDir,'models.json'),join(dataDir,'agent','models.json'));chmodSync(join(dataDir,'agent','models.json'),0o600);
const ctx=await createApp({dataDir,defaultProvider:base.defaultProvider,defaultModel:base.defaultModel,defaultThinking:'off'});
let checks=0;const evidence:any={engine:'original Pi 0.86.1 RPC',model:base.defaultModel,checks:[],started_at:new Date().toISOString()};
function ok(name:string,details:any={}){checks++;evidence.checks.push({name,...details});console.log('LIVE_PASS',name,JSON.stringify(details));}
try{
 await ctx.app.ready();const ws=ctx.store.workspaces()[0];const id=randomUUID(),now=Date.now();
 ctx.store.exec('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?)',id,ws.id,'原生 Pi 实机验收',join(dataDir,'sessions',id+'.jsonl'),base.defaultProvider,base.defaultModel,'off',0,now,now);
 const t0=performance.now();const metadata=await ctx.manager.metadata(id);assert(metadata.models.some((x:any)=>x.id===base.defaultModel));ok('native RPC model metadata',{models:metadata.models.length,startup_ms:Math.round(performance.now()-t0)});
 writeFileSync(join(ws.path,'input.json'),JSON.stringify({values:[11,17,23]}));
 const cmd={operation_id:randomUUID(),type:'prompt' as const,message:'这是一个隔离的端到端验收目录。请读取当前目录的 input.json，把 values 数组的和写入 result.json，格式 {"sum":51}。必须用 bash 运行 node 读取 result.json 并断言 sum===51。不要访问任何其他目录，不要联网。最后用中文一句话报告实际结果。'};
 const receipt=await ctx.manager.command(id,cmd);const again=await ctx.manager.command(id,cmd);assert(again.duplicate);assert.equal(receipt.run?.id,again.run?.id);ok('same operation accepted once by real host');
 const runId=receipt.run!.id,start=Date.now();let progress=0;
 while(['queued','starting','running','retrying','waiting_for_user','cancelling'].includes(ctx.store.run(runId)!.state)){
  if(Date.now()-start>210000){await ctx.manager.command(id,{operation_id:randomUUID(),type:'stop'});throw Error('Real model acceptance exceeded its bounded 210 second budget');}
  if(Date.now()-progress>15000){const p=ctx.manager.snapshot(id);console.log('LIVE_PROGRESS',p.run?.state,p.projection.status,p.projection.tools.map(t=>({name:t.name,state:t.state})));progress=Date.now();}
  await delay(300);
 }
 const run=ctx.store.run(runId)!;assert.equal(run.state,'completed',run.error||'real run failed');assert.equal(JSON.parse(readFileSync(join(ws.path,'result.json'),'utf8')).sum,51);
 const snapshot=ctx.manager.snapshot(id);assert(snapshot.projection.tools.some(x=>x.name==='bash'&&x.state==='completed'));
 ok('real model read/write/bash and result verified',{elapsed_ms:Date.now()-start,tools:snapshot.projection.tools.map(x=>({name:x.name,state:x.state}))});
 const messages=readTranscript(ctx.store.session(id)!.pi_path);assert(messages.some(x=>x.role==='assistant'));assert(messages.some(x=>x.role==='toolResult'));ok('original Pi JSONL is readable',{messages:messages.length});
 const before=textOf(messages.at(-1)!.content);const runtime=ctx.manager.runtimes.get(id)!;await runtime.rpc.close();ctx.manager.runtimes.delete(id);
 const restored=await ctx.manager.ensure(id);assert.equal(textOf(restored.projection.messages.at(-1)!.content),before);ok('native process closed and same session restored without re-prompting');
 evidence.state='passed';evidence.check_count=checks;
}catch(e:any){evidence.state='failed';evidence.error=e.message;process.exitCode=1;console.error('LIVE_ACCEPTANCE_FAILED',e.message);}finally{
 await ctx.app.close();evidence.finished_at=new Date().toISOString();mkdirSync(join(base.root,'docs/evidence'),{recursive:true});writeFileSync(join(base.root,'docs/evidence/live-acceptance.json'),JSON.stringify(evidence,null,2)+'\n');rmSync(dataDir,{recursive:true,force:true});
}
