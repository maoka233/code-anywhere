import {nativeRunPhase} from '../shared/native-run-phase.js';
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {readFileSync} from 'node:fs';import {join} from 'node:path';import {routeFixture,waitFor} from './agy-route-helper.js';import {historyStep,answerStep} from './agy-history-helper.js';import {AGY_SEAMLESS_CONTINUE} from '../server/agy-continuity.js';

test('Opus 4.6 -> 5.5 routes seamlessly: one logical chat, no visible branch, lineage audit, source native untouched',async()=>{const f=await routeFixture();try{
 const old=f.agyChats.history.capture(f.session.id),sourceSteps=structuredClone(f.native.values.get(f.source));await f.select();await f.send();const s=f.agyChats.row(f.session.id);
 assert.equal(s.account_mode,'auto');assert.equal(s.account_id,f.b);assert.notEqual(s.native_id,f.source);assert.equal(f.agyChats.nativeOwner(s.id),f.b);
 assert.equal(f.transfers.length,1);assert(f.transfers[0].sourceHome.endsWith(f.a));assert(f.transfers[0].targetHome.endsWith(f.b));assert.equal(f.drivers[1].ctx.session.native_id,s.native_id);assert.deepEqual(f.drivers[1].sent,['切换后的新问题']);
 assert.equal(f.store.all('SELECT * FROM agy_chat_versions WHERE session_id=?',s.id).length,0);assert.deepEqual(f.agyChats.history.versions(s.id),[]);
 const lineage=f.store.all<any>('SELECT * FROM agy_native_lineage WHERE session_id=?',s.id);assert.equal(lineage.length,1);assert.equal(lineage[0].from_native,f.source);assert.equal(lineage[0].to_native,s.native_id);assert.equal(lineage[0].from_account,f.a);assert.equal(lineage[0].to_account,f.b);
 assert.deepEqual(f.agyChats.snapshot(s.id).messages.slice(0,old.messages.length).map(m=>m.id),old.messages.map(m=>m.id));assert.deepEqual(f.native.values.get(f.source),sourceSteps);
 assert.equal(f.agyChats.list().length,1);assert.equal(readFileSync(join(f.project,'owner.txt'),'utf8'),'keep existing operations');
 assert.equal(f.agyChats.snapshot(s.id).metadata.model,'claude-opus-5-5-high');f.drivers[1].result();
 // Switching back also transfers current history; it must not revive the stale A branch.
 const bNative=s.native_id!;await f.select('claude-opus-4-6-thinking');await f.send('切回后的新问题');assert.equal(f.transfers[1].nativeId,bNative);assert(f.transfers[1].sourceHome.endsWith(f.b));assert.equal(f.drivers[2].sent.length,1);assert.equal(f.agyChats.nativeOwner(s.id),f.a);
}finally{await f.cleanup();}});

test('native transfer failure retains original account/native history and closes the failed runtime without permanent uncertain lock',async()=>{const f=await routeFixture();try{
 await f.select();f.control.transferFailure=true;const op=randomUUID();await f.send('保留此新输入',op);const view=f.agyChats.snapshot(f.session.id);assert.equal(view.run?.state,'failed');assert.equal(view.session.native_id,f.source);assert.equal(view.session.account_id,f.a);assert.equal(f.drivers.length,1);assert.equal(f.agyChats.runtimes.size,0);assert.equal(f.agyChats.history.versions(f.session.id).length,0);
 await f.send('保留此新输入',op);assert.equal(f.transfers.length,1);f.control.transferFailure=false;await f.send('用户明确再次发送');assert.equal(f.drivers.at(-1)!.sent[0],'用户明确再次发送');
}finally{await f.cleanup();}});

test('wrong native init after successful copy cannot activate target or send input; confirmed stop releases the gate',async()=>{const f=await routeFixture();try{
 await f.select();f.control.wrongInit=true;await f.send();assert.equal(f.drivers[1].sent.length,0);assert.equal(f.drivers[1].alive,false);assert.equal(f.agyChats.row(f.session.id).native_id,f.source);assert.equal(f.agyChats.row(f.session.id).account_id,f.a);assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'failed');assert.match(f.agyChats.snapshot(f.session.id).run?.error||'',/身份不匹配/);assert.equal(f.agyChats.runtimes.size,0);
 f.control.wrongInit=false;await f.send('新的明确输入');assert.equal(f.drivers[2].sent.length,1);
}finally{await f.cleanup();}});

test('slow migration is acknowledged durably while native input remains gated; duplicates and reads never replay',async()=>{const f=await routeFixture();let unblock!:()=>void;try{
 await f.select();f.control.transferGate=new Promise(r=>unblock=r);const op=randomUUID(),start=Date.now();const out=await f.send('慢速切换测试',op);assert(Date.now()-start<1500);assert.equal(out.run.state,'starting');assert.equal(f.drivers.length,1);assert.match(f.agyChats.snapshot(f.session.id).run?.phase||'',/准备完整上下文/);
 await f.send('慢速切换测试',op);for(let i=0;i<5;i++)f.agyChats.snapshot(f.session.id);assert.equal(f.transfers.length,1);assert.equal(f.agyChats.row(f.session.id).native_id,f.source);unblock();await waitFor(()=>f.drivers.length===2&&f.drivers[1].sent.length===1);assert.equal(f.drivers[1].sent[0],'慢速切换测试');
}finally{unblock?.();await f.cleanup();}});

test('stopping during migration sends nothing and does not change native branch',async()=>{const f=await routeFixture();let unblock!:()=>void;try{
 await f.select();f.control.transferGate=new Promise(r=>unblock=r);await f.send();const stopped=f.agyChats.stop(f.session.id,randomUUID());unblock();const receipt=await stopped;assert.equal(receipt.stopped,true);assert.equal(f.agyChats.row(f.session.id).native_id,f.source);assert.equal(f.drivers.length,1);assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'cancelled');assert.equal(f.agyChats.runtimes.size,0);
}finally{unblock?.();await f.cleanup();}});

test('manual selection changes desired account, not native owner; no-prompt preparation preserves old history and is idempotent',async()=>{const f=await routeFixture();try{
 await f.select();await f.agyChats.switchAccount(f.session.id,{operation_id:randomUUID(),account_id:f.b});assert.equal(f.agyChats.nativeOwner(f.session.id),f.a);const messages=f.agyChats.history.capture(f.session.id).messages,b={operation_id:randomUUID(),revision:f.agyChats.row(f.session.id).revision};
 const r=await f.agyChats.prepareRoute(f.session.id,b);assert.equal(r.taskSubmitted,false);assert.equal(r.prepared,true);assert.equal(f.drivers[1].sent.length,0);assert.equal(f.agyChats.runtimes.size,0);assert.deepEqual(f.agyChats.history.capture(f.session.id).messages,messages);await f.agyChats.prepareRoute(f.session.id,b);assert.equal(f.transfers.length,1);assert.equal(f.agyChats.row(f.session.id).account_mode,'manual');
}finally{await f.cleanup();}});

test('legacy corrupted current account is recovered from earliest native binding, not the last route',async()=>{const f=await routeFixture();try{
 f.events.flush();f.store.exec('DELETE FROM agy_native_owners WHERE native_id=?',f.source);await f.select();f.store.exec('UPDATE agy_chats SET account_id=? WHERE id=?',f.b,f.session.id);
 f.events.publish(f.session.id,null,'agy_chat',{patches:[{type:'session',session:f.agyChats.row(f.session.id)}]},true);f.events.flush();assert.equal(f.agyChats.nativeOwner(f.session.id),f.a);await f.send();assert(f.transfers[0].sourceHome.endsWith(f.a));assert.equal(f.drivers[1].sent.length,1);
}finally{await f.cleanup();}});

test('late events from a replaced generation cannot mutate or finish the next task',async()=>{const f=await routeFixture();try{
 const old=f.drivers[0];await f.select();await f.send();const id=f.agyChats.active(f.session.id)!.id;old.ctx.onExit(Error('late old exit'));old.emit({event:'init',conversation_id:randomUUID()});old.result('ERROR');assert.equal(f.agyChats.active(f.session.id)?.id,id);assert.equal(f.agyChats.snapshot(f.session.id).metadata.model,'claude-opus-5-5-high');assert.equal(f.drivers[1].alive,true);
}finally{await f.cleanup();}});

test('quota failover uses verified history transfer instead of an empty conversation and never repeats prior tools',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');await f.send('新的纯模型请求');const d=f.drivers.at(-1)!;d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:2,step_type:'user_input',state:'DONE'}});f.native.seed(d.nativeId,[...f.native.values.get(d.nativeId)!.steps,historyStep('新的纯模型请求')]);d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:'quota exhausted'}});await waitFor(()=>f.transfers.length===1&&f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);assert.notEqual(f.agyChats.row(f.session.id).native_id,f.source);assert.equal(f.drivers.at(-1)!.sent[0],AGY_SEAMLESS_CONTINUE);assert.equal(f.agyChats.snapshot(f.session.id).messages.filter(m=>m.role==='user'&&m.blocks[0].text==='新的纯模型请求').length,1);
}finally{await f.cleanup();}});

test('manual-account quota stops without automatic replay or account change',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');await f.agyChats.switchAccount(f.session.id,{operation_id:randomUUID(),account_id:f.a});await f.send('任务');const d=f.drivers.at(-1)!;
 d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:'quota exhausted'}});await new Promise(r=>setTimeout(r,50));assert.equal(f.transfers.length,0);assert.equal(f.agyChats.snapshot(f.session.id).run?.state,'failed');assert.equal(d.sent.length,1);
}finally{await f.cleanup();}});

test('quota after native tool effects continues seamlessly on the next account with a hidden continuation; every turn stays rewindable',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');const op=randomUUID();await f.send('任务',op);const d=f.drivers.at(-1)!;assert.equal(d.ctx.account?.id,f.a);
 d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:2,step_type:'user_input',state:'DONE'}});
 d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:3,step_type:'tool',tool_name:'write_to_file',state:'DONE',tool_info:{parameters:{TargetFile:'/fixture'},output:'done'}}});
 f.native.seed(f.source,[...f.native.values.get(f.source)!.steps,historyStep('任务'),answerStep('tool fixture')]);
 const quota='Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h56m34s.';
 d.ctx.onNotice(quota);d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:quota}});
 await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);const next=f.drivers.at(-1)!,s=f.agyChats.row(f.session.id);
 assert.deepEqual(next.sent,[AGY_SEAMLESS_CONTINUE]);assert.equal(d.sent.length,1);assert.equal(f.transfers.length,1);assert.notEqual(s.native_id,f.source);assert.equal(s.account_id,f.b);
 const reset=f.store.one<any>('SELECT reset_at FROM agy_account_quota WHERE account_id=?',f.a);assert(reset.reset_at>Date.now()+4*3600000);
 let snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.run?.state,'running');assert(!snap.messages.some(m=>m.role==='notice'&&/quota/i.test(m.blocks[0]?.text||'')));
 assert.equal(snap.messages.filter(m=>m.role==='user').length,2);assert.equal(snap.messages.find(m=>m.id===op)!.nativeId,s.native_id+':2');assert.deepEqual(f.agyChats.history.versions(f.session.id),[]);
 next.step=6;next.emit({event:'step_update',step_update:{conversation_id:next.nativeId,step_index:5,step_type:'user_input',state:'DONE'}});next.text('完成剩余步骤');next.result();
 snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.run?.state,'completed');assert.deepEqual(snap.metadata.hiddenInputs,[s.native_id+':5']);assert.equal(snap.messages.find(m=>m.id===op)!.nativeId,s.native_id+':2');
 f.native.seed(s.native_id!,[...f.native.values.get(s.native_id!)!.steps,historyStep(AGY_SEAMLESS_CONTINUE),answerStep('完成剩余步骤')]);
 const view=await f.agyChats.history.points(f.session.id);assert.deepEqual(view.points.map(p=>p.text),['原始任务，已完成工具操作','任务']);assert(view.points.every(p=>p.canRewind));
 const p=await f.agyChats.history.preview(f.session.id,op),receipt=await f.agyChats.history.rewind(f.session.id,{operation_id:randomUUID(),target:p.point.id,expected_revision:p.revision});
 assert.equal(receipt.draft,'任务');assert.equal(f.native.lastInclusive,1);assert.equal(f.agyChats.snapshot(f.session.id).messages.filter(m=>m.role==='user').length,1);assert.equal(f.agyChats.nativeOwner(f.session.id),f.b);
}finally{await f.cleanup();}});

test('prepare-route is authenticated, revision-checked, rejects extra payload and cannot race active tasks',async()=>{const f=await routeFixture();try{
 const url='/api/agy-chat/'+f.session.id+'/prepare-route',payload={operation_id:randomUUID(),revision:f.agyChats.row(f.session.id).revision};assert.equal((await f.app.inject({method:'POST',url,headers:{origin:f.origin},payload})).statusCode,401);assert.equal((await f.app.inject({method:'POST',url,headers:f.headers,payload:{...payload,message:'not accepted'}})).statusCode,400);await f.send();assert.equal((await f.app.inject({method:'POST',url,headers:f.headers,payload})).statusCode,409);assert.equal(f.transfers.length,0);
}finally{await f.cleanup();}});

test('Antigravity displays its actual startup phase while Claude keeps its existing default',()=>{const run={id:'startup',state:'starting',phase:'正在切换账号、校验完整上下文…',started_at:Date.now(),last_activity:Date.now()} as any;assert.match(nativeRunPhase(run,true),/校验完整上下文/);assert.equal(nativeRunPhase(run),'正在准备');assert.equal(nativeRunPhase({...run,state:'stopping'},true),'正在停止');});
