/** Opt-in, three tiny synthetic live turns: Luna → Sub/Grok → Luna.
 * Separate temp session/config, capped output and timeout, no tools, no user
 * history. Never modifies production provider configuration. */
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';import {tmpdir,homedir} from 'node:os';import {join} from 'node:path';import {createHash,randomUUID} from 'node:crypto';import assert from 'node:assert/strict';
import {loadConfig,atomicJson} from '../server/config.js';import {applyExecutionPolicy} from '../server/execution-policy.js';import {PiRpc} from '../server/rpc.js';
if(!process.argv.includes('--live'))throw Error('Explicit --live required');
const production=loadConfig(),modelPath=join(production.agentDir,'models.json'),source=readFileSync(modelPath),providers=JSON.parse(source.toString()).providers;
const subOnly=process.argv.includes('--sub-only');
const plan=subOnly?[['sub','grok-4.7'],['sub','grok-4.6'],['sub','grok-4.7']]:[['luna','gpt-6-luna'],['sub','grok-4.7'],['luna','gpt-6-luna']];
const dir=mkdtempSync(join(tmpdir(),'pa-continuity-live-')),report:any={status:'started',targetMode:subOnly?'sub-cross-protocol':'luna-sub-cross-provider',checks:[],turns:[],scope:'Three bounded live model calls on synthetic history, tools disabled; no original user session/task or upstream configuration changed'};
const config=loadConfig({dataDir:dir,defaultProvider:plan[0][0],defaultModel:plan[0][1],defaultThinking:'low',execution:{maxRetries:0,requestTimeoutMs:30000,idleTimeoutMs:15000}});applyExecutionPolicy(config);
const selected:any={};for(const [p,id]of plan){const provider=providers[p],model=provider?.models?.find((m:any)=>m.id===id);if(!model)throw Error('Configured fixture target unavailable: '+p+'/'+id);const existing=selected[p]?.models||[];selected[p]={...provider,models:[...existing.filter((m:any)=>m.id!==id),{...model,maxTokens:512}]};}
atomicJson(join(config.agentDir,'models.json'),{providers:selected});mkdirSync(join(config.agentDir,'extensions'),{recursive:true});writeFileSync(join(config.agentDir,'extensions','fixture-no-tools.mjs'),"export default function(pi){pi.on('before_agent_start',()=>{pi.setActiveTools([]);});pi.on('tool_call',()=>({block:true,reason:'Live continuity verification never executes tools.'}));}");
const nativePath=join(dir,'sessions','continuity.jsonl'),code='PA-CONT-'+randomUUID().slice(0,8);let rpc:PiRpc|undefined;
function settled(){return new Promise<any[]>((resolve,reject)=>{const seen:any[]=[];const listener=(e:any)=>{seen.push(e);if(e.type==='agent_settled'){clearTimeout(t);rpc!.off('event',listener);resolve(seen);}};const t=setTimeout(()=>{rpc!.off('event',listener);reject(Error('bounded_live_deadline'));void rpc!.close();},40000);rpc!.on('event',listener);});}
try{
 rpc=new PiRpc(config,join(dir,'daily'),nativePath,plan[0][0],plan[0][1],'low');await rpc.request('get_state');
 for(let i=0;i<plan.length;i++){
  const [provider,model]=plan[i];await rpc.request('set_model',{provider,modelId:model});const started=Date.now(),done=settled();
  await rpc.request('prompt',{message:i===0?`这是客户端续聊验收，不执行任务。请记住唯一验收代号 ${code}。只回复这个代号，不解释，不调用工具。`:'请原样回复本会话最早给出的唯一验收代号。不要解释，不要调用工具。'});
  const events=await done,last=events.filter(e=>e.type==='message_end'&&e.message?.role==='assistant').at(-1)?.message,text=(last?.content||[]).filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('');
  let errorMessage=String(last?.errorMessage||'');for(const p of Object.values(selected) as any[])if(typeof p.apiKey==='string'&&p.apiKey.length>4)errorMessage=errorMessage.split(p.apiKey).join('[redacted]');errorMessage=errorMessage.replace(/(?:Bearer\s+|sk-)[A-Za-z0-9_.-]+/gi,'[redacted]').slice(0,1200);
  const result={provider,model,errorMessage,durationMs:Date.now()-started,stopReason:last?.stopReason,codePreserved:text.includes(code),toolExecutions:events.filter(e=>e.type==='tool_execution_start').length,upstreamResponses:events.filter(e=>e.type==='pa_provider_request'&&e.state==='responded').map(e=>e.status),filteredThinking:events.filter(e=>e.type==='pa_context_prepared').map(e=>e.removedThinking)};report.turns.push(result);
  if(result.stopReason!=='stop'||!result.codePreserved||result.toolExecutions)throw Error('live_continuity_not_confirmed_for_'+provider+'_'+model);
  report.checks.push('live turn '+(i+1)+' preserves synthetic continuity on '+provider+'/'+model);console.log('LIVE_TURN',JSON.stringify(result));
 }
 report.status='passed';
}catch(e:any){report.status='failed';report.errorCode=String(e.message).startsWith('live_continuity_')||e.message==='bounded_live_deadline'?e.message:'live_upstream_or_transport_error';}
finally{await rpc?.close();report.productionModelsUnchanged=createHash('sha256').update(readFileSync(modelPath)).digest('hex')===createHash('sha256').update(source).digest('hex');report.finished=new Date().toISOString();rmSync(dir,{recursive:true,force:true});const evidence=join(config.root,'docs/evidence/model-continuity-20260929');mkdirSync(evidence,{recursive:true});writeFileSync(join(evidence,subOnly?'live-sub-protocols.json':'live.json'),JSON.stringify(report,null,2)+'\n');console.log('LIVE_CONTINUITY_RESULT',JSON.stringify(report));}
if(report.status!=='passed')process.exitCode=1;
