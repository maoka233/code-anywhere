import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {assessAgyTurnResult,isCurrentAgyQuota,agyResultFingerprint} from '../server/agy-turn-result.js';
import {historyStep,answerStep} from './agy-history-helper.js';import {nativeAgyFingerprint} from '../server/agy-native-history.js';
import {routeFixture,waitFor} from './agy-route-helper.js';import {AGY_SEAMLESS_CONTINUE} from '../server/agy-continuity.js';
import {agyRunErrorTitle,agyResultEvidenceLabel} from '../shared/agy-result-view.js';
const interrupted='The stream was interrupted. Please continue the task you were working on.';
const quota='Individual quota reached. Resets in 4h.';
const nativeEof='API error (attempt 1): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF';
const errorStep=(message=interrupted)=>({type:'CORTEX_STEP_TYPE_ERROR_MESSAGE',status:'CORTEX_STEP_STATUS_DONE',errorMessage:{error:{userErrorMessage:message}},metadata:{executionId:'current'}});
function fixture(message=interrupted){const id=randomUUID(),prompt='Do the task',response='Finished with verified output',steps:any[]=[{...historyStep(prompt),metadata:{executionId:'current'}},errorStep(message),{...answerStep(response),metadata:{executionId:'current',modelUsage:{inputTokens:'12',outputTokens:'5'}}}],t={id,steps,status:'CASCADE_RUN_STATUS_IDLE',fingerprint:nativeAgyFingerprint(steps)},raw={status:'ERROR',conversation_id:id,error:message,response},stop={inputKey:id+':0',lastRootKey:id+':2',fullyIdle:true,terminationReason:'NO_TOOL_CALL'};return {id,prompt,response,t,raw,stop,assess:()=>assessAgyTurnResult(raw,t,id+':0',prompt,stop)};}
for(const message of [interrupted,quota,'API error (attempt 1): UNAVAILABLE (code 503): No capacity available'])test('same-turn native recovery isolates typed '+message.slice(0,32),()=>{const f=fixture(message),r=f.assess();assert.equal(r.decision,'recovered-error-isolated');assert.equal(r.status,'SUCCESS');assert.deepEqual(r.recoveredErrorIndices,[1]);assert.equal(r.finalKey,f.id+':2');assert(!isCurrentAgyQuota(r));assert.deepEqual(r.usage,{input_tokens:12,output_tokens:5,total_tokens:17});});
test('every recovery proof is required, not merely answer text or a global idle flag',()=>{for(const message of [interrupted,nativeEof])for(const kind of ['no-stop','stale-input','stale-final','other-execution','no-error-execution','different-response','running','pending','new-input','tools','foreign-id','unmatched-error']){const f=fixture(message);if(kind==='no-stop')f.stop.terminationReason='';if(kind==='stale-input')f.stop.inputKey=f.id+':1';if(kind==='stale-final')f.stop.lastRootKey=f.id+':1';if(kind==='other-execution')f.t.steps[2].metadata.executionId='other';if(kind==='no-error-execution')delete f.t.steps[1].metadata.executionId;if(kind==='different-response')f.raw.response='unrelated';if(kind==='running')f.t.status='CASCADE_RUN_STATUS_RUNNING';if(kind==='pending')f.t.steps[1].status='CORTEX_STEP_STATUS_RUNNING';if(kind==='new-input'){f.t.steps.splice(2,0,historyStep('Later question'));f.stop.lastRootKey=f.id+':3';}if(kind==='tools')f.t.steps[2].plannerResponse.toolCalls=[{name:'run_command'}];if(kind==='foreign-id')f.raw.conversation_id=randomUUID();if(kind==='unmatched-error')f.raw.error='A newer unrecorded error';const r=f.assess();assert.notEqual(r.status,'SUCCESS',kind);assert(!isCurrentAgyQuota(r),kind);}});
test('terminal errors after an answer remain failures, including a new quota error',()=>{for(const message of [interrupted,quota,nativeEof,nativeEof.replace(': EOF',': unexpected EOF')]){const f=fixture();f.t.steps.push(errorStep(message));f.stop.lastRootKey=f.id+':3';const r=f.assess();assert.equal(r.decision,'current-error');assert.equal(r.status,'ERROR');assert.equal(r.currentErrorIndex,3);assert.equal(r.error,message);}});
test('policy, tool and unrecognized errors are not erased by a later answer',()=>{for(const message of ['PERMISSION_DENIED: tool not allowed','Tool exited with status 1','Unknown execution error']){const f=fixture(message),r=f.assess();assert.equal(r.status,'ERROR');assert.equal(r.error,message);}});
test('missing normal termination after a recoverable quota stops for reconciliation without switching accounts',()=>{const f=fixture(quota);f.stop.terminationReason='ERROR';const r=f.assess();assert.equal(r.status,'UNVERIFIED');assert.equal(r.decision,'unverified');assert(!isCurrentAgyQuota(r));});
test('multiple recovered native errors remain auditable without duplicating indices',()=>{const f=fixture();f.t.steps.splice(2,0,errorStep(quota));f.stop.lastRootKey=f.id+':3';assert.deepEqual(f.assess().recoveredErrorIndices,[1,2]);});
test('stable result fingerprint includes execution and usage metadata excluded by rewind fingerprint',()=>{const f=fixture(),a=agyResultFingerprint(f.t),old=nativeAgyFingerprint(f.t.steps);f.t.steps[2].metadata.executionId='replaced';assert.equal(nativeAgyFingerprint(f.t.steps),old);assert.notEqual(agyResultFingerprint(f.t),a);});
async function service(message=interrupted){const f=await routeFixture();await f.select('shared-model');const prompt='Original task only once',answer='Verified final',sent=await f.send(prompt),d=f.drivers.at(-1)!;(d as any).resultScope='conversation';const start=f.native.values.get(d.nativeId)!.steps.length;d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:start,step_type:'user_input',state:'DONE'}});f.native.seed(d.nativeId,[...f.native.values.get(d.nativeId)!.steps,{...historyStep(prompt),metadata:{executionId:'current'}},errorStep(message),{...answerStep(answer),metadata:{executionId:'current',modelUsage:{inputTokens:'12',outputTokens:'5'}}}]);d.step=start+2;d.text(answer);const r=f.agyChats.runtimes.get(f.session.id)!;await f.agyChats.hook(f.session.id,r,{kind:'Stop',conversationId:d.nativeId,fullyIdle:true,terminationReason:'NO_TOOL_CALL'},new AbortController().signal);const event={event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:message,response:answer}};return {...f,d,r,start,event,sent};}
for(const message of [interrupted,nativeEof])test('real service isolates '+(message===nativeEof?'native API EOF':'stream interruption')+' exactly once without replay or quota depletion',async()=>{const f=await service(message);try{f.d.emit(f.event);f.d.emit(f.event);await waitFor(()=>!f.agyChats.active(f.session.id));const snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.run?.state,'completed');assert.equal(snap.run?.error,null);assert.equal(snap.metadata.lastResultEvidence?.decision,'recovered-error-isolated');assert.equal(f.transfers.length,0);assert.equal(f.drivers.flatMap(d=>d.sent).filter(m=>m==='Original task only once').length,1);assert(!f.drivers.flatMap(d=>d.sent).includes(AGY_SEAMLESS_CONTINUE));assert.equal(f.store.all("SELECT * FROM agy_account_quota WHERE window='runtime'").length,0);const rows=f.store.all<any>('SELECT data FROM agy_run_result_receipts');assert.equal(rows.length,1);const receipt=JSON.parse(rows[0].data);assert.equal(receipt.rawError,message);assert.equal(receipt.proof.version,'terminal-proof-v1');assert.equal(receipt.proof.stop.terminationReason,'NO_TOOL_CALL');assert.equal(receipt.proof.fingerprint.length,64);await f.agyChats.release(f.session.id);assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'completed');}finally{await f.cleanup();}});
for(const kind of ['injection','tool-injection','background','permission','pending-approval','changed-stop','changed-metadata'])test('service refuses recovered success with '+kind,async()=>{const f=await service();try{if(kind==='injection')f.r.injections.push('Pending instruction');if(kind==='tool-injection')f.r.toolInjections.push({name:'test',args:{}});if(kind==='background')f.r.view.tasks.push({id:'pending-child',description:'Pending child',state:'running'});if(kind==='permission')f.r.denied='Native permission denied';if(kind==='pending-approval')(f.agyChats as any).pending.set('fixture',{runtime:f.r,cancel(){(f.agyChats as any).pending.delete('fixture');}});if(kind==='changed-stop'||kind==='changed-metadata'){const original=f.agyChats.history.native;f.agyChats.history.native=async c=>{const client=await original(c),read=client.read.bind(client);let n=0;client.read=async id=>{const t=structuredClone(await read(id));if(++n===2){if(kind==='changed-stop')f.r.stopProof=undefined;else t.steps.at(-1)!.metadata!.executionId='changed';}return t;};return client;};}f.d.emit(f.event);await waitFor(()=>!f.agyChats.active(f.session.id));assert.notEqual(f.agyChats.snapshot(f.session.id).run?.state,'completed');if(kind==='permission')assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'failed');assert.equal(f.transfers.length,0);assert.equal(f.store.all("SELECT * FROM agy_account_quota WHERE window='runtime'").length,0);}finally{f.r.view.tasks=[];await f.cleanup();}});
test('visible outcomes separate stopped, unverified, history conflict and actual failure',()=>{assert.equal(agyRunErrorTitle({state:'cancelled',error:'x'}),'已停止');assert.equal(agyRunErrorTitle({state:'interrupted',error:'x'}),'本轮结束状态未确认');assert.equal(agyRunErrorTitle({state:'failed',error:'目标账号已有不同的原生历史，未覆盖或切换'}),'账号切换未完成');assert.equal(agyRunErrorTitle({state:'failed',error:interrupted}),'本轮执行异常');assert.match(agyResultEvidenceLabel('recovered-error-isolated'),/中途异常已恢复/);});

test('new work arriving during native controller close still blocks recovered success',async()=>{const f=await service();try{const original=f.agyChats.history.native;f.agyChats.history.native=async context=>{const c=await original(context),close=c.close.bind(c);c.close=async()=>{await close();f.r.injections.push('New instruction during close');};return c;};f.d.emit(f.event);await waitFor(()=>!f.agyChats.active(f.session.id));assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'interrupted');assert.equal(f.transfers.length,0);assert(!f.drivers.flatMap(d=>d.sent).includes(AGY_SEAMLESS_CONTINUE));}finally{await f.cleanup();}});


for(const [name,message]of [
 ['daily model endpoint EOF',nativeEof],
 ['daily model endpoint unexpected EOF',nativeEof.replace(': EOF',': unexpected EOF')],
 ['production model endpoint EOF',nativeEof.replace('daily-cloudcode-pa.googleapis.com','cloudcode-pa.googleapis.com')],
])test('same-turn native recovery recognizes '+name,()=>{
 const f=fixture(message);
 // Actual agy 1.5.12 reports this in shortError, without the other aliases.
 f.t.steps[1].errorMessage={error:{shortError:message,errorId:'native-eof-fixture'}};
 const r=f.assess();
 assert.equal(r.decision,'recovered-error-isolated');assert.equal(r.status,'SUCCESS');
 assert.deepEqual(r.recoveredErrorIndices,[1]);assert.equal(r.finalKey,f.id+':2');
 assert.equal(isCurrentAgyQuota(r),false);
});

test('EOF outside the exact native model POST envelope is never swallowed by a later answer',()=>{
 for(const message of [
  'EOF','unexpected EOF','Tool exited with error: EOF','SSH connection failed: EOF',
  'API error (attempt 1): unexpected EOF',
  'Tool output: '+nativeEof,
  nativeEof.replace('request failed: Post','request failed: Get'),
  nativeEof.replace('https://','http://'),
  nativeEof.replace('daily-cloudcode-pa.googleapis.com','api.example.com'),
  nativeEof.replace('daily-cloudcode-pa.googleapis.com','daily-cloudcode-pa.googleapis.com.evil.example'),
  nativeEof.replace('/v1internal:streamGenerateContent?alt=sse','/download/file'),
  nativeEof.replace('https://','https://user:password@'),
  nativeEof.replace(': EOF',': EOF; permission denied'),
  nativeEof.replace(': EOF',': x509: certificate signed by unknown authority'),
  nativeEof.replace(': EOF',': 403 Forbidden'),
 ]){
  const r=fixture(message).assess();assert.equal(r.decision,'current-error',message);
  assert.equal(r.status,'ERROR',message);assert.equal(r.error,message);
 }
});

test('mixed recoverable EOF and a real tool failure remain an error',()=>{
 const f=fixture(nativeEof);f.t.steps.splice(2,0,errorStep('Tool exited with status 1'));
 f.stop.lastRootKey=f.id+':3';const r=f.assess();
 assert.equal(r.decision,'current-error');assert.equal(r.status,'ERROR');
 assert.equal(r.error,'Tool exited with status 1');
});

test('recovered EOF with a pending instruction remains unverified without task replay',async()=>{
 const f=await service(nativeEof);
 try{
  f.r.injections.push('New instruction is still pending');
  f.d.emit(f.event);await waitFor(()=>!f.agyChats.active(f.session.id));
  assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'interrupted');
  assert.equal(f.drivers.flatMap(d=>d.sent).filter(m=>m==='Original task only once').length,1);
  assert(!f.drivers.flatMap(d=>d.sent).includes(AGY_SEAMLESS_CONTINUE));
  assert.equal(f.transfers.length,0);
  assert.equal(f.store.all("SELECT * FROM agy_account_quota WHERE window='runtime'").length,0);
 }finally{await f.cleanup();}
});
