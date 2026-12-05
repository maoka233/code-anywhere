import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {agyQuotaExhausted,agyQuotaResetAt,alignAgyInputs,AGY_SEAMLESS_CONTINUE} from '../server/agy-continuity.js';
import {AgyEventProjector} from '../server/agy-events.js';
import {routeFixture,waitFor} from './agy-route-helper.js';import {historyStep,answerStep} from './agy-history-helper.js';

test('quota classification covers the official Individual quota message and never treats capacity/503 as quota',()=>{
 assert(agyQuotaExhausted('Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h56m34s.'));
 assert(agyQuotaExhausted('RESOURCE_EXHAUSTED'));assert(agyQuotaExhausted('quota exhausted'));
 assert(!agyQuotaExhausted('No capacity available for model X; UNAVAILABLE (code 503)'));assert(!agyQuotaExhausted('network EOF'));
 const now=1_000_000;assert.equal(agyQuotaResetAt('Resets in 4h56m34s.',now),now+(4*3600+56*60+34)*1000);assert.equal(agyQuotaResetAt('no hint',now),undefined);
});

test('alignment: verified anchors, unique skips of unconfirmed prompts only, ambiguity left unmapped',()=>{
 const n='N',raw=(...t:string[])=>t.map((text,i)=>({key:n+':'+i*2,text}));
 // exact sequence (zero skips), including repeated identical text
 assert.deepEqual(alignAgyInputs(n,raw('a','a'),[{id:'1',text:'a'},{id:'2',text:'a'}]),['1','2']);
 // an unconfirmed (never delivered) prompt is skipped when the result is unique
 assert.deepEqual(alignAgyInputs(n,raw('a','c'),[{id:'1',text:'a'},{id:'2',text:'b',unconfirmed:true},{id:'3',text:'c'}]),['1','3']);
 // confirmed prompts are never skipped
 assert.deepEqual(alignAgyInputs(n,raw('a','c'),[{id:'1',text:'a'},{id:'2',text:'b'},{id:'3',text:'c'}]),[undefined,undefined]);
 // two equally valid embeddings -> refuse to guess
 assert.deepEqual(alignAgyInputs(n,raw('a'),[{id:'1',text:'a',unconfirmed:true},{id:'2',text:'a',unconfirmed:true}]),[undefined]);
 // a verified anchor resolves what text alone cannot, and isolates gaps
 assert.deepEqual(alignAgyInputs(n,raw('a','x','a'),[{id:'1',text:'a',unconfirmed:true},{id:'2',text:'a',nativeId:'N:0'},{id:'3',text:'x'},{id:'4',text:'a',nativeId:'N:4'}]),['2','3','4']);
 // a stamp for a different native key of the same conversation is a mismatch
 assert.deepEqual(alignAgyInputs(n,raw('a'),[{id:'1',text:'a',nativeId:'N:9'}]),[undefined]);
});

test('projector stamps only the first ROOT user input; child-agent and injected inputs never re-stamp; hidden turns never stamp',()=>{
 const patches:any[]=[];const p=new AgyEventProjector('run',x=>patches.push(x),'page-1');
 p.consume({conversation_id:'child',step_index:0,step_type:'user_input',state:'DONE'},'root');
 p.consume({conversation_id:'root',step_index:3,step_type:'user_input',state:'RUNNING'},'root');
 p.consume({conversation_id:'root',step_index:3,step_type:'user_input',state:'DONE'},'root');
 p.consume({conversation_id:'root',step_index:9,step_type:'user_input',state:'DONE'},'root');
 assert.deepEqual(patches,[{type:'identity',id:'page-1',nativeId:'root:3'}]);assert.equal(p.inputKey,'root:3');
 const hidden:any[]=[];const h=new AgyEventProjector('run',x=>hidden.push(x),'page-1',true);
 h.consume({conversation_id:'root',step_index:5,step_type:'user_input',state:'DONE'},'root');assert.deepEqual(hidden,[]);assert.equal(h.inputKey,'root:5');
});

test('prompt that never reached native is marked undelivered and does not block later rewinds after an account route',async()=>{const f=await routeFixture();try{
 await f.select();f.control.transferFailure=true;const lost=randomUUID();await f.send('没有送达的输入',lost);
 let snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.run?.state,'failed');assert.equal(snap.messages.find(m=>m.id===lost)!.undelivered,true);
 f.control.transferFailure=false;const op=randomUUID();await f.send('再次发送',op);const d=f.drivers.at(-1)!;assert.deepEqual(d.sent,['再次发送']);
 d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:3,step_type:'user_input',state:'DONE'}});d.step=4;d.text('答复');d.result();
 const s=f.agyChats.row(f.session.id);snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.messages.find(m=>m.id===op)!.nativeId,s.native_id+':3');assert.equal(snap.messages.find(m=>m.id===lost)!.undelivered,true);
 f.native.seed(s.native_id!,[...f.native.values.get(s.native_id!)!.steps,historyStep('再次发送'),answerStep('答复')]);
 const view=await f.agyChats.history.points(f.session.id);assert.deepEqual(view.points.map(p=>[p.text,p.canRewind]),[['原始任务，已完成工具操作',true],['再次发送',true]]);assert.deepEqual(view.versions,[]);
}finally{await f.cleanup();}});

test('no-tool quota failover delivers the prompt once, keeps one page message and never shows quota to the client',async()=>{const f=await routeFixture();try{
 await f.select('shared-model');const op=randomUUID();await f.send('纯模型请求',op);const d=f.drivers.at(-1)!;d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:2,step_type:'user_input',state:'DONE'}});f.native.seed(d.nativeId,[...f.native.values.get(d.nativeId)!.steps,historyStep('纯模型请求')]);
 d.ctx.onNotice('Individual quota reached. Resets in 1h.');d.emit({event:'result',result:{conversation_id:d.nativeId,status:'ERROR',error:'Individual quota reached. Resets in 1h.'}});
 await waitFor(()=>f.drivers.at(-1)!.ctx.account?.id===f.b&&f.drivers.at(-1)!.sent.length===1);assert.deepEqual(f.drivers.at(-1)!.sent,[AGY_SEAMLESS_CONTINUE]);assert.equal(f.drivers.flatMap(x=>x.sent).filter(x=>x==='纯模型请求').length,1);
 const snap=f.agyChats.snapshot(f.session.id);assert.equal(snap.run?.state,'running');assert.equal(snap.messages.filter(m=>m.role==='user'&&m.id===op).length,1);assert(!snap.messages.some(m=>m.role==='notice'));assert.notEqual(snap.metadata.hiddenInputs?.length,1);
 assert.equal(f.drivers.at(-1)!.sent[0],AGY_SEAMLESS_CONTINUE);
}finally{await f.cleanup();}});

test('legacy "账号切换" versions collapse into the logical conversation without deleting rows',async()=>{const f=await routeFixture();try{
 const id=f.session.id,st=f.store,msgs=f.agyChats.history.capture(id).messages,now=Date.now();const v1=randomUUID(),v2=randomUUID(),v3=randomUUID();
 const data=(messages:any[])=>JSON.stringify({messages,meta:null,approvals:[],runId:null,accountId:f.a});
 st.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',v1,id,f.source,f.a,'原始分支',now,data(msgs.slice(0,1)));
 st.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',v2,id,f.source,f.b,'账号切换 · 完整上下文',now+1,data(msgs));
 st.exec('INSERT INTO agy_chat_versions VALUES(?,?,?,?,?,?,?)',v3,id,f.source,f.a,'回退：另一条思路',now+2,data([{...msgs[0],id:'other'}]));
 st.exec('INSERT INTO agy_chat_history VALUES(?,?,?)',id,v2,null);
 const versions=f.agyChats.history.versions(id);assert.deepEqual(versions.map(v=>v.id),[v2,v3]);assert(!versions.some(v=>v.title.includes('账号切换')));assert.equal(versions.find(v=>v.current)!.id,v2);
 assert.equal(st.all('SELECT id FROM agy_chat_versions WHERE session_id=?',id).length,3);
}finally{await f.cleanup();}});
