import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {agyQuotaExhausted,alignAgyInputs,AGY_SEAMLESS_CONTINUE} from '../server/agy-continuity.js';
import {routeFixture,waitFor} from './agy-route-helper.js';
import {historyFixture,historyStep,answerStep} from './agy-history-helper.js';
import {installAgyHooks} from '../server/agy-hooks.js';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';

const quota='Individual quota reached. Resets in 4h.';
function record(f:any,d:any,text:string,index:number){d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:index,step_type:'user_input',state:'DONE'}});const old=f.native.values.get(d.nativeId)!.steps;f.native.seed(d.nativeId,[...old,historyStep(text)]);}
function addAccount(f:any){const id=randomUUID(),now=Date.now();f.store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,'third fixture',null,null,1,30,'ready','{}',now);f.store.exec('INSERT INTO agy_account_observations VALUES(?,?)',id,JSON.stringify({models:[{value:'shared-model',label:'Shared'}],lastSuccessAt:now,nextRefreshAt:now+600000}));return id;}

test('audit: model capacity is not account quota and unrelated error objects cannot become strings of proof',()=>{
 assert.equal(agyQuotaExhausted('MODEL_CAPACITY_EXHAUSTED'),false);
 assert.equal(agyQuotaExhausted('model capacity exhausted; retry later'),false);
 assert.equal(agyQuotaExhausted({message:'Individual quota reached'}),true);
});
test('audit: foreign native identities and duplicate anchor claims never map by text',()=>{
 const raw=[{key:'N:0',text:'same'}];
 assert.deepEqual(alignAgyInputs('N',raw,[{id:'x',text:'same',nativeId:'OTHER:0'}]),[undefined]);
 assert.deepEqual(alignAgyInputs('N',raw,[{id:'x',text:'same',nativeId:'N:0'},{id:'y',text:'same',nativeId:'N:0'}]),[undefined]);
});
test('audit: an actual user message identical to a hidden continuation string remains visible and rewindable',async()=>{const f=await routeFixture();try{
 const id=randomUUID();await f.send(AGY_SEAMLESS_CONTINUE,id);const d=f.drivers.at(-1)!;record(f,d,AGY_SEAMLESS_CONTINUE,2);d.step=3;d.text('ordinary user request');d.result();f.native.seed(d.nativeId,[...f.native.values.get(d.nativeId)!.steps,answerStep('ordinary user request')]);
 const h=await f.agyChats.history.points(f.session.id);assert(h.points.some(p=>p.messageId===id&&p.canRewind));
}finally{await f.cleanup();}});
test('audit: accepted stdin without an input receipt is not proof of nondelivery; never replay the original task',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');await f.send('unknown receipt task');const d=f.drivers.at(-1)!;d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:quota}});
 await new Promise(r=>setTimeout(r,150));assert.equal(f.drivers.flatMap(x=>x.sent).filter(x=>x==='unknown receipt task').length,1);assert.notEqual(f.agyChats.snapshot(f.session.id).run?.state,'completed');
}finally{await f.cleanup();}});
test('audit: multiple quota boundaries retain one run, preserve user stamp, and accumulate usage',async()=>{const f=await routeFixture();try{
 const third=addAccount(f);await f.select('shared-model');const id=randomUUID();await f.send('three attempts',id);const d=f.drivers.at(-1)!;record(f,d,'three attempts',2);
 d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:quota,usage:{input_tokens:10,output_tokens:2}}});
 await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);const b=f.drivers.at(-1)!;record(f,b,AGY_SEAMLESS_CONTINUE,f.native.values.get(b.nativeId)!.steps.length);
 b.emit({event:'result',result:{conversation_id:b.nativeId,status:'ERROR',error:quota,usage:{input_tokens:20,output_tokens:3}}});
 await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===third&&f.drivers.at(-1)!.sent.length===1);const c=f.drivers.at(-1)!;record(f,c,AGY_SEAMLESS_CONTINUE,f.native.values.get(c.nativeId)!.steps.length);c.result('SUCCESS',{input_tokens:30,output_tokens:4});
 const snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.run?.state,'completed');assert.equal(snap.messages.filter(m=>m.role==='user'&&m.id===id).length,1);assert.deepEqual(JSON.parse(snap.run!.usage!),{input_tokens:60,output_tokens:9});assert.equal(f.agyChats.history.versions(f.session.id).length,0);
}finally{await f.cleanup();}});
test('audit: duplicate quota result during an in-progress transition does not terminate that transition',async()=>{const f=await routeFixture();let release!:()=>void;try{
 await f.select('shared-model');await f.send('one transition');const d=f.drivers.at(-1)!;record(f,d,'one transition',2);f.control.transferGate=new Promise(r=>release=r);const result={event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:quota}};d.emit(result);d.emit(result);release();
 await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'running');
}finally{release?.();await f.cleanup();}});

test('audit: readback recovers an accepted input whose stream receipt was lost and uses hidden continuation',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');const id=randomUUID();await f.send('readback accepted task',id);const d=f.drivers.at(-1)!;f.native.seed(d.nativeId,[...f.native.values.get(d.nativeId)!.steps,historyStep('readback accepted task')]);
 d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:quota}});
 await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);assert.deepEqual(f.drivers.at(-1)!.sent,[AGY_SEAMLESS_CONTINUE]);assert.equal(f.agyChats.snapshot(f.session.id).messages.find(m=>m.id===id)!.nativeId,f.drivers.at(-1)!.nativeId+':2');
}finally{await f.cleanup();}});
test('audit: native startup quota tries another eligible account before sending original input exactly once',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');const factory=f.agyChats.factory;(f.agyChats as any).factory=(ctx:any)=>{const d=factory(ctx);if(ctx.account?.id===f.a)d.ready=Promise.reject(Error(quota));return d;};
 await f.send('start only once');await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);assert.deepEqual(f.drivers.at(-1)!.sent,['start only once']);assert.equal(f.drivers.flatMap(d=>d.sent).filter(t=>t==='start only once').length,1);assert.equal(f.drivers.filter(d=>d.ctx.account?.id===f.a).at(-1)!.alive,false);
}finally{await f.cleanup();}});
test('audit: all exhausted accounts stop once with honest reason; next model request does not retry them',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');f.agyChats.accounts.markExhausted(f.b,'shared-model');await f.send('last account');const d=f.drivers.at(-1)!;record(f,d,'last account',2);d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:quota}});
 assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'failed');assert.match(f.agyChats.snapshot(f.session.id).run?.error||'',/没有可用的备用账号/);assert.equal(f.agyChats.accounts.choose('shared-model'),undefined);assert.equal(f.transfers.length,0);
}finally{await f.cleanup();}});
test('audit: rewind forks only the requested prefix; later subagents no longer disable earlier clean history',async()=>{const f=await historyFixture();try{
 const original=f.native.values.get(f.source)!,steps=structuredClone(original.steps);steps[3].invokeSubagent={results:[{conversationId:randomUUID()}]};f.native.seed(f.source,steps);
 const base=f.agyChats.history.native;f.agyChats.history.native=async c=>{const client=await base(c);return {...client,forkAll:async source=>{assert(!source.steps.some(s=>s.invokeSubagent),'Native cannot fork a prefix containing subagents');return client.forkAll(source);}};};const h=await f.agyChats.history.points(f.session.id);assert.equal(h.points[1].canRewind,true);assert.equal(h.points[2].canRewind,false);assert.match(h.points[2].reason||'',/子代理/);
 const p=await f.agyChats.history.preview(f.session.id,h.points[1].id);await f.agyChats.history.rewind(f.session.id,{operation_id:randomUUID(),target:p.point.id,expected_revision:p.revision});assert.equal(f.native.values.get(f.agyChats.row(f.session.id).native_id!)!.steps.length,2);assert.deepEqual(f.native.values.get(f.source)!.steps,steps);
}finally{await f.cleanup();}});
test('audit: explicit rewind branch is never collapsed by a later account route prefix',async()=>{const f=await routeFixture();try{
 const m=f.agyChats.history.capture(f.session.id).messages,now=Date.now(),a=randomUUID(),b=randomUUID();const view=(messages:any[])=>JSON.stringify({messages,meta:null,approvals:[],runId:null,accountId:f.a});
 f.store.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',a,f.session.id,f.source,f.a,'回退：保留我的分支',now,view(m.slice(0,1)));
 f.store.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',b,f.session.id,f.source,f.b,'账号切换 · 完整上下文',now+1,view(m));f.store.exec('INSERT INTO agy_chat_history VALUES(?,?,?)',f.session.id,b,null);
 assert(f.agyChats.history.versions(f.session.id).some(v=>v.id===a));
}finally{await f.cleanup();}});
test('audit: hooks are installed in the actual worker account HOME, preserving its existing hooks',()=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-scoped-hooks-')),home=join(dir,'account');mkdirSync(join(home,'.gemini/config'),{recursive:true});writeFileSync(join(home,'.gemini/config/hooks.json'),JSON.stringify({ownerHook:{enabled:true}}));
 try{const r=installAgyHooks({root:process.cwd()} as any,home);assert.equal(r.path,join(home,'.gemini/config/hooks.json'));const j=JSON.parse(readFileSync(r.path,'utf8'));assert.equal(j.ownerHook.enabled,true);assert.equal(j['pi-anywhere-agy'].enabled,true);assert.equal(installAgyHooks({root:process.cwd()} as any,home).changed,false);}finally{rmSync(dir,{recursive:true,force:true});}
});

test('audit: late native identity persists even when the page input is outside the in-memory view',async()=>{const f=await routeFixture();try{
 const id=randomUUID();await f.send('long run receipt',id);const d=f.drivers.at(-1)!,r=f.agyChats.runtimes.get(f.session.id)!;r.view.messages=r.view.messages.filter(m=>m.id!==id);d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:2,step_type:'user_input',state:'DONE'}});f.agyChats.flush(f.session.id,r);const row=f.store.one<{data:string}>('SELECT data FROM agy_chat_messages WHERE id=?',id)!;assert.equal(JSON.parse(row.data).nativeId,d.nativeId+':2');
}finally{await f.cleanup();}});
test('audit: explicit history rewind preserves manual account intent separately from canonical native ownership',async()=>{const f=await historyFixture();try{
 const account=randomUUID();f.store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',account,'manual fixture',null,null,1,10,'ready','{}',Date.now());await f.agyChats.switchAccount(f.session.id,{operation_id:randomUUID(),account_id:account});const p=await f.agyChats.history.preview(f.session.id,f.original.messages[2].id);await f.agyChats.history.rewind(f.session.id,{operation_id:randomUUID(),target:p.point.id,expected_revision:p.revision});assert.equal(f.agyChats.row(f.session.id).account_mode,'manual');assert.equal(f.agyChats.row(f.session.id).account_id,account);assert.equal(f.agyChats.nativeOwner(f.session.id),null);
}finally{await f.cleanup();}});
