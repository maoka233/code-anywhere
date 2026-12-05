import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskWatch,terminalEvidence} from '../server/task-watch.js';
import {quietProgress} from '../shared/task-progress.js';
import {defaultExecution} from '../server/execution-policy.js';
import {fixture,until,FakeRpc} from './helpers.js';

const policy=defaultExecution;
test('clock and repeated empty/identical output do not count as task progress',()=>{
 const w=new TaskWatch(1000);w.observe({type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:{}},2000);
 w.observe({type:'pa_tool_deadline',toolCallId:'t',timeoutSeconds:600},2100);
 w.observe({type:'tool_execution_update',toolCallId:'t',partialResult:{content:[{type:'text',text:'one'}]}},3000);
 w.observe({type:'tool_execution_update',toolCallId:'t',partialResult:{content:[{type:'text',text:'one'}]}},6000);
 w.observe({type:'heartbeat'},9000);assert.equal(w.lastProgressAt,3000);assert.equal(w.summary().deadlineAt,602000);
 assert.ok(w.timeoutReason(633000,policy));
});
test('long explicit commands and long tasks with genuine progress are not blanket-cancelled',()=>{
 const w=new TaskWatch(0);w.observe({type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:{timeout:7200}},1000);
 assert.equal(w.timeoutReason(3600000,policy),undefined);
 w.observe({type:'tool_execution_end',toolCallId:'t'},7000000);w.observe({type:'message_update',assistantMessageEvent:{delta:'text'}},30000000);
 assert.equal(w.timeoutReason(30000001,policy),undefined);
});
test('human confirmation, compaction, and unknown tool duration are not age-based cancellations',()=>{
 for(const type of ['compaction_start','extension_ui_request','tool_execution_start']){
  const w=new TaskWatch(0);w.observe({type,method:'confirm',toolCallId:'x',toolName:'custom'},1000);assert.equal(w.timeoutReason(99999999,policy),undefined);
 }
});
test('model silent budget is phase-local and respects configured retry timeout',()=>{
 const w=new TaskWatch(0);w.observe({type:'agent_start'},1000);assert.equal(w.timeoutReason(360000,policy),undefined);assert.ok(w.timeoutReason(500000,policy));
 w.observe({type:'message_update',assistantMessageEvent:{delta:'thinking'}},499000);assert.equal(w.timeoutReason(500000,policy),undefined);
});
test('terminal recovery requires a current final reply and complete real tool pairs',()=>{
 const user={role:'user',content:'ask',timestamp:10};const final={role:'assistant',content:[],timestamp:20,stopReason:'stop'};
 assert.equal(terminalEvidence([user,final],15),true);assert.equal(terminalEvidence([user,final],30),false);
 const call={role:'assistant',content:[{type:'toolCall',id:'t'}],timestamp:16};
 assert.equal(terminalEvidence([user,call,final],15),false);
 assert.equal(terminalEvidence([user,call,{role:'toolResult',toolCallId:'t',content:'done'},final],15),true);
 assert.equal(terminalEvidence([user],1),false);
});
test('quiet UI uses last work activity, not an eight-hour timer or transport heartbeat',()=>{
 const p=quietProgress({phase:'tool',lastProgressAt:1000,phaseStartedAt:0,toolName:'bash',deadlineAt:600000},121000);
 assert.equal(p.quiet,true);assert.match(p.label,/2 分钟无新进展/);assert.match(p.detail,/剩余约 8 分钟/);
 assert.equal(quietProgress({phase:'waiting',lastProgressAt:1000,phaseStartedAt:0},9999999).quiet,false);
});
test('explicit stop grace is bounded even while fresh output or a stale confirmation remains',async()=>{
 const f=await running();try{
  f.r.cancelRequested=true;f.r.cancelRequestedAt=Date.now()-61000;f.r.watch!.lastProgressAt=Date.now();
  f.r.projection.ui.push({id:'old',method:'confirm',title:'old',expires_at:null});f.store.setRun(f.runId,'cancelling');
  await f.manager.checkTasks();await until(()=>f.store.run(f.runId)!.state==='cancelled');assert.equal(f.rpc.calls.filter(c=>c.type==='prompt').length,1);
 }finally{await f.close();}
});
async function running(){const f=await fixture();const s=await f.session();await f.manager.command(s.id,{operation_id:'watch-command-one',type:'prompt',message:'fixture'});await until(()=>f.instances.some(r=>r.calls.some(c=>c.type==='prompt')));const r=f.manager.runtimes.get(s.id)!;const rpc=r.rpc as FakeRpc;return{...f,s,r,rpc,runId:f.manager.currentRun(s.id)!.id};}
function nativeState(f:Awaited<ReturnType<typeof running>>,state:any){const old=f.rpc.request.bind(f.rpc);f.rpc.request=async(type,args={}):Promise<any>=>type==='get_state'?{sessionFile:f.s.pi_path,isStreaming:true,isCompacting:false,pendingMessageCount:0,...state}:old(type,args);}
test('lost completion event recovers from two idle probes and persisted terminal evidence without a prompt',async()=>{
 const f=await running();try{
  f.rpc.message({role:'assistant',content:[{type:'text',text:'done'}],stopReason:'stop',timestamp:Date.now()});nativeState(f,{isStreaming:false});
  const now=Date.now()+60000;await f.manager.checkTasks(now);assert.equal(f.store.run(f.runId)!.state,'running');await f.manager.checkTasks(now+31000);
  assert.equal(f.store.run(f.runId)!.state,'completed');assert.equal(f.rpc.calls.filter(c=>c.type==='prompt').length,1);assert.equal(f.manager.locks.has(f.runId),false);
 }finally{await f.close();}
});
test('idle without a final answer is interrupted, never fabricated as success',async()=>{
 const f=await running();try{nativeState(f,{isStreaming:false});const now=Date.now()+60000;await f.manager.checkTasks(now);await f.manager.checkTasks(now+31000);await until(()=>f.store.run(f.runId)!.state==='interrupted');assert.equal(f.rpc.calls.filter(c=>c.type==='prompt').length,1);}finally{await f.close();}
});
test('known command overdue beyond grace ends the existing run, no replay or new worker',async()=>{
 const f=await running();try{nativeState(f,{});f.rpc.emit('event',{type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:{timeout:1}});await f.manager.checkTasks(Date.now()+62000);await until(()=>f.store.run(f.runId)!.state==='interrupted');assert.match(f.store.run(f.runId)!.error!,/命令期限/);assert.equal(f.rpc.calls.filter(c=>c.type==='prompt').length,1);}finally{await f.close();}
});
test('quiet long command stays running before its explicit deadline',async()=>{
 const f=await running();try{nativeState(f,{});f.rpc.emit('event',{type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:{timeout:7200}});await f.manager.checkTasks(Date.now()+3600000);assert.equal(f.store.run(f.runId)!.state,'running');assert.equal(f.rpc.calls.filter(c=>c.type==='abort').length,0);}finally{await f.close();}
});
test('confirmation wait remains intentional even after 500 minutes',async()=>{
 const f=await running();try{f.rpc.emit('event',{type:'extension_ui_request',id:'confirm',method:'confirm',title:'Confirm'});await f.manager.checkTasks(Date.now()+500*60000);assert.equal(f.store.run(f.runId)!.state,'waiting_for_user');assert.equal(f.rpc.calls.filter(c=>c.type==='abort').length,0);}finally{await f.close();}
});
test('nonresponsive worker is closed after exhausted phase budget and two failed probes',async()=>{
 const f=await running();try{const old=f.rpc.request.bind(f.rpc);f.rpc.request=async(type,args={}):Promise<any>=>{if(['get_state','abort','clear_queue'].includes(type))throw Error('fixture no response');return old(type,args);};const now=Date.now()+500000;await f.manager.checkTasks(now);assert.equal(f.store.run(f.runId)!.state,'running');await f.manager.checkTasks(now+31000);assert.equal(f.store.run(f.runId)!.state,'interrupted');assert.equal(f.rpc.alive,false);assert.equal(f.manager.locks.has(f.runId),false);assert.equal(f.instances.length,1);}finally{await f.close();}
});
test('new native output arriving during a health probe prevents a stale interruption',async()=>{
 const f=await running();try{const old=f.rpc.request.bind(f.rpc);f.rpc.request=async(type,args={}):Promise<any>=>{if(type==='get_state'){f.rpc.emit('event',{type:'message_update',assistantMessageEvent:{delta:'new output'}});return{isStreaming:true,isCompacting:false,pendingMessageCount:0};}return old(type,args);};await f.manager.checkTasks(Date.now()+600000);assert.equal(f.store.run(f.runId)!.state,'running');assert.equal(f.rpc.calls.filter(c=>c.type==='abort').length,0);}finally{await f.close();}
});
