import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AdmissionGate} from '../server/admission-gate.js';
import {createApp} from '../server/app.js';
import {newPairCode} from '../server/auth.js';
import {FakeRpc,until,fixture} from './helpers.js';
import {FakeChatDriver} from './claude-chat-helper.js';
import {FakeAgyDriver} from './agy-helper.js';

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return {promise,resolve};}
const body=(message='concurrency fixture')=>({operation_id:randomUUID(),message});

test('shared admission overlaps sends, waits for current readers, and gives a queued mutation priority',async()=>{
 const gate=new AdmissionGate(),a=deferred(),b=deferred(),writer=deferred(),events:string[]=[];
 const first=gate.shared(async()=>{events.push('a');await a.promise;});
 const second=gate.shared(async()=>{events.push('b');await b.promise;});
 await until(()=>events.length===2);
 const mutation=gate.exclusive(async()=>{events.push('mutation');await writer.promise;});
 const later=gate.shared(async()=>{events.push('later');});
 a.resolve();await first;assert.deepEqual(events,['a','b']);
 b.resolve();await until(()=>events.includes('mutation'));assert.deepEqual(events,['a','b','mutation']);
 writer.resolve();await Promise.all([second,mutation,later]);assert.deepEqual(events,['a','b','mutation','later']);
 await assert.rejects(gate.exclusive(async()=>{throw Error('fixture rejection');}),/fixture rejection/);
 await gate.shared(async()=>{events.push('recovered');});assert.equal(events.at(-1),'recovered');
});

async function multiFixture(chatReady?:Promise<void>,piReady?:Promise<void>){
 const dir=mkdtempSync(join(tmpdir(),'pa-concurrency-')),project=join(dir,'project');mkdirSync(project);
 const pis:FakeRpc[]=[],chats:FakeChatDriver[]=[],agys:FakeAgyDriver[]=[];
 const ctx=await createApp({dataDir:dir,port:4431,defaultProvider:'fixture',defaultModel:'fixture-model'},
  (_config,_cwd,path)=>{const d=new FakeRpc(path);if(piReady&&!pis.length){const request=d.request.bind(d);d.request=async(type,args)=>{if(type==='get_state')await piReady;return request(type,args);};}pis.push(d);return d;},
  c=>{const d=new FakeChatDriver(c);if(chatReady&&!chats.length){const initial=d.ready;d.ready=chatReady.then(()=>initial);}chats.push(d);return d;},
  c=>{const d=new FakeAgyDriver(c);agys.push(d);return d;});
 await ctx.app.ready();
 const workspaceId=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',workspaceId,'Shared fixture',project,Date.now());
 const pair=newPairCode(ctx.store,ctx.config),res=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4431'},payload:{code:pair.code}});
 const headers={origin:'http://127.0.0.1:4431',cookie:res.cookies[0].name+'='+res.cookies[0].value};
 const profile=ctx.claudeChats.connections.save({name:'Concurrency fixture',baseUrl:'https://fixture.invalid',apiKey:'dummy-fixture-key',model:'fixture'});
 async function pi(){const r=await ctx.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id:workspaceId}});assert.equal(r.statusCode,200,r.body);return r.json();}
 const claude=()=>ctx.claudeChats.create({id:randomUUID(),workspace_id:workspaceId,profile_id:profile.id});
 const agy=()=>ctx.agyChats.create({id:randomUUID(),workspace_id:workspaceId});
 return {...ctx,dir,project,workspaceId,headers,pis,chats,agys,pi,claude,agy,async cleanup(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}

test('Pi, Claude and Antigravity independently run within the same checkout in either admission order',async()=>{
 const f=await multiFixture();try{
  const a=await f.pi(),b=await f.pi(),c=f.claude(),d=f.claude(),g=f.agy(),h=f.agy();
  await f.agyChats.send(g.id,body('agy one'));
  await f.manager.command(a.id,{...body('pi one'),type:'prompt'});
  await f.claudeChats.send(c.id,body('claude one'));
  await f.manager.command(b.id,{...body('pi two'),type:'prompt'});
  await f.agyChats.send(h.id,body('agy two'));
  await f.claudeChats.send(d.id,body('claude two'));
  await until(()=>f.pis.length===2&&f.pis.every(x=>x.calls.some(c=>c.type==='prompt')));
  assert.equal(f.manager.currentRun(a.id)?.state,'running');assert.equal(f.manager.currentRun(b.id)?.state,'running');
  assert.equal(f.claudeChats.active(c.id)?.state,'running');assert.equal(f.claudeChats.active(d.id)?.state,'running');
  assert.equal(f.agyChats.active(g.id)?.state,'running');assert.equal(f.agyChats.active(h.id)?.state,'running');
  assert.throws(()=>f.claudeChats.assertWorkspace(c.id),/工作区/);
  assert.throws(()=>f.agyChats.assertWorkspace(g.id),/工作区/);
  assert.equal((await f.workspaceManagement.preview(f.workspaceId)).canDelete,false);
  await f.manager.command(a.id,{operation_id:randomUUID(),type:'stop'});await until(()=>!f.manager.currentRun(a.id));
  assert.equal(f.manager.currentRun(b.id)?.state,'running');assert.equal(f.claudeChats.active(c.id)?.state,'running');assert.equal(f.agyChats.active(g.id)?.state,'running');
 }finally{await f.cleanup();}
});

test('a slow Claude startup does not queue another conversation and a later mutation waits for both admissions',async()=>{
 const ready=deferred(),f=await multiFixture(ready.promise);let first:Promise<any>|undefined;
 try{
  const a=f.claude(),b=f.claude();first=f.claudeChats.send(a.id,body('slow'));
  await until(()=>f.chats.length===1);
  const second=await f.claudeChats.send(b.id,body('fast'));
  assert.equal(second.run.state,'running');assert.equal(f.chats[1].calls.filter(x=>x.message).length,1);assert.equal(f.chats[0].calls.length,0);
  let entered=false;const mutation=f.claudeChats.serial('send-admission',async()=>{entered=true;assert(f.claudeChats.active(a.id));assert(f.claudeChats.active(b.id));});
  await new Promise(r=>setTimeout(r,20));assert.equal(entered,false);
  ready.resolve();await first;await mutation;assert.equal(entered,true);
 }finally{ready.resolve();await first?.catch(()=>{});await f.cleanup();}
});

test('exclusive admission blocks a new send and duplicate same-session sends still dispatch exactly once',async()=>{
 const f=await multiFixture(),release=deferred();let exclusive:Promise<void>|undefined,send:Promise<any>|undefined;
 try{
  const s=f.claude();let entered=false;exclusive=f.claudeChats.serial('send-admission',async()=>{entered=true;await release.promise;});await until(()=>entered);
  const request=body('once');send=f.claudeChats.send(s.id,request);
  await new Promise(r=>setTimeout(r,20));assert.equal(f.chats.length,0);
  release.resolve();await exclusive;await send;
  const duplicate=await f.claudeChats.send(s.id,request);assert.equal(duplicate.duplicate,true);assert.equal(f.chats[0].calls.filter(x=>x.message).length,1);
  await assert.rejects(f.claudeChats.send(s.id,body('second simultaneous')),/本轮尚未结束/);
 }finally{release.resolve();await exclusive?.catch(()=>{});await send?.catch(()=>{});await f.cleanup();}
});

test('file/history mutation leases still block all engines until the lease is released',async()=>{
 const f=await multiFixture();try{
  const p=await f.pi(),c=f.claude(),g=f.agy();f.manager.locks.set('fixture-file-undo',f.project);
  await f.manager.command(p.id,{...body(),type:'prompt'});assert.equal(f.manager.currentRun(p.id)?.state,'queued');
  await assert.rejects(f.claudeChats.send(c.id,body()),/文件或历史操作/);
  await assert.rejects(f.agyChats.send(g.id,body()),/文件或历史操作/);
  assert.equal(f.chats.length,0);assert.equal(f.agys.length,0);
  f.manager.locks.delete('fixture-file-undo');f.manager.pump();await until(()=>f.pis[0]?.calls.some(c=>c.type==='prompt'));
  await f.claudeChats.send(c.id,body());await f.agyChats.send(g.id,body());
  assert.equal(f.claudeChats.active(c.id)?.state,'running');assert.equal(f.agyChats.active(g.id)?.state,'running');
 }finally{await f.cleanup();}
});

test('an unresolved persisted native undo blocks sibling sends even without a live in-memory lease',async()=>{
 const f=await multiFixture();try{
  const p=await f.pi(),c=f.claude(),owner=f.agy(),g=f.agy();
  f.store.exec('INSERT INTO agy_native_undo_ops VALUES(?,?,?,?,?)',randomUUID(),owner.id,randomUUID(),'uncertain',JSON.stringify({kind:'native-rewind'}));
  await f.manager.command(p.id,{...body(),type:'prompt'});assert.equal(f.manager.currentRun(p.id)?.state,'queued');
  await assert.rejects(f.claudeChats.send(c.id,body()),/文件或历史操作/);
  await assert.rejects(f.agyChats.send(g.id,body()),/文件或历史操作/);
  assert.equal(f.chats.length+f.agys.length+f.pis.length,0);
 }finally{await f.cleanup();}
});

test('two Pi rows referencing the same native history cannot run together',async()=>{
 const f=await fixture();try{
  const a=await f.session(),b=await f.session();f.store.exec('UPDATE sessions SET pi_path=? WHERE id=?',a.pi_path,b.id);
  await f.manager.command(a.id,{...body('owner'),type:'prompt'});await until(()=>f.instances[0]?.calls.some(c=>c.type==='prompt'));
  await f.manager.command(b.id,{...body('alias'),type:'prompt'});assert.equal(f.manager.currentRun(b.id)?.state,'queued');assert.equal(f.instances.length,1);
  f.instances[0].finish();await until(()=>f.instances[1]?.calls.some(c=>c.type==='prompt'));assert.equal(f.manager.currentRun(b.id)?.state,'running');
 }finally{await f.close();}
});

test('two Claude rows referencing the same native history cannot dispatch overlapping tasks',async()=>{
 const f=await multiFixture();try{
  const a=f.claude(),b=f.claude();await f.claudeChats.send(a.id,body('owner'));
  f.store.exec('UPDATE claude_chats SET native_id=? WHERE id=?',f.claudeChats.row(a.id).native_id,b.id);
  await assert.rejects(f.claudeChats.send(b.id,body('alias')),/同一原生历史/);
  assert.equal(f.chats.length,1);assert.equal(f.chats[0].calls.filter(x=>x.message).length,1);
 }finally{await f.cleanup();}
});

test('a failed Pi worker retains its own native lease until close without blocking an unrelated session',async()=>{
 const f=await fixture(),closed=deferred();let closeStarted=false;
 try{
  const a=await f.session(),b=await f.session();await f.manager.command(a.id,{...body('first'),type:'prompt'});await until(()=>f.instances[0]?.calls.some(c=>c.type==='prompt'));
  const old=f.instances[0],close=old.close.bind(old);old.close=async()=>{closeStarted=true;await closed.promise;await close();};
  const oldRun=f.manager.currentRun(a.id)!;f.manager.fail(oldRun.id,'interrupted','fixture failed');await until(()=>closeStarted);
  await f.manager.command(a.id,{...body('new owner turn'),type:'prompt'});assert.equal(f.manager.currentRun(a.id)?.state,'queued');
  await f.manager.command(b.id,{...body('independent'),type:'prompt'});await until(()=>f.instances.length===2&&f.instances[1].calls.some(c=>c.type==='prompt'));
  closed.resolve();await until(()=>f.instances.length===3&&f.instances[2].calls.some(c=>c.type==='prompt'));
  assert.equal(f.manager.currentRun(a.id)?.state,'running');assert.equal(f.manager.currentRun(b.id)?.state,'running');
 }finally{closed.resolve();await f.close();}
});

test('cancelling Pi during native readiness cannot erase or replay the replacement turn',async()=>{
 const ready=deferred(),f=await multiFixture(undefined,ready.promise);
 try{
  const s=await f.pi();const first=await f.manager.command(s.id,{...body('cancel before delivery'),type:'prompt'});
  await until(()=>f.pis.length===1);await f.manager.command(s.id,{operation_id:randomUUID(),type:'stop'});
  const second=await f.manager.command(s.id,{...body('replacement only'),type:'prompt'});ready.resolve();
  await until(()=>f.pis[0].calls.some(c=>c.type==='prompt'));assert.equal(f.pis.length,1);
  assert.equal(f.store.run(first.run!.id)?.state,'cancelled');assert.equal(f.manager.currentRun(s.id)?.id,second.run!.id);
  assert.equal(f.manager.runtimes.get(s.id)?.runId,second.run!.id);assert.deepEqual(f.pis[0].calls.filter(c=>c.type==='prompt').map(c=>c.args.message),['replacement only']);
 }finally{ready.resolve();await f.cleanup();}
});

test('simultaneous same-session Claude submissions share one dispatch and reject a different pending prompt',async()=>{
 const ready=deferred(),f=await multiFixture(ready.promise);const pending:Promise<any>[]=[];
 try{
  const s=f.claude(),request=body('exactly once');pending.push(f.claudeChats.send(s.id,request));
  await until(()=>f.chats.length===1);pending.push(f.claudeChats.send(s.id,request));
  const different=f.claudeChats.send(s.id,body('must not send'));const rejected=assert.rejects(different,/本轮尚未结束/);
  ready.resolve();const replies=await Promise.all(pending);await rejected;
  assert.equal(replies[1].duplicate,true);assert.equal(f.chats.length,1);assert.equal(f.chats[0].calls.filter(c=>c.message).length,1);
 }finally{ready.resolve();await Promise.allSettled(pending);await f.cleanup();}
});

test('Claude background ownership protects file undo while a different conversation can keep working',async()=>{
 const f=await multiFixture();try{
  const a=f.claude(),b=f.claude();await f.claudeChats.send(a.id,body());
  f.chats[0].emit({type:'system',subtype:'task_started',task_id:'background-fixture',description:'fixture background'});
  f.chats[0].emit({type:'result',subtype:'success',is_error:false,result:'foreground done'});
  assert.equal(f.claudeChats.active(a.id),undefined);assert.equal(f.claudeChats.background(a.id),true);
  assert.throws(()=>f.claudeChats.assertWorkspace(b.id),/后台任务/);
  await f.claudeChats.send(b.id,body('independent conversation'));assert.equal(f.claudeChats.active(b.id)?.state,'running');
  assert.equal((await f.workspaceManagement.preview(f.workspaceId)).canDelete,false);
 }finally{await f.cleanup();}
});

test('Claude native alias guard also covers metadata, info and native-setting worker startup',async()=>{
 const f=await multiFixture();try{
  const a=f.claude(),b=f.claude();await f.claudeChats.send(a.id,body('owner'));
  f.store.exec('UPDATE claude_chats SET native_id=? WHERE id=?',f.claudeChats.row(a.id).native_id,b.id);
  f.chats[0].emit({type:'result',subtype:'success',is_error:false,result:'owner idle'});
  for(const suffix of ['/metadata','/info?kind=commands']){
   const result=await f.app.inject({url:'/api/claude-chat/'+b.id+suffix,headers:f.headers});assert.equal(result.statusCode,409,result.body);assert.match(result.body,/同一原生历史/);
  }
  await assert.rejects(f.claudeChats.send(b.id,body('/effort low')),/同一原生历史/);
  const settings=await f.app.inject({method:'POST',url:'/api/claude-chat/'+b.id+'/settings',headers:f.headers,payload:{operation_id:randomUUID(),revision:1,effort:'low'}});
  assert.equal(settings.statusCode,409,settings.body);assert.equal(f.chats.length,1);
  assert.equal(f.claudeChats.runtimes.has(b.id),false);
  await f.claudeChats.release(a.id,f.claudeChats.runtimes.get(a.id)!);
  const after=await f.app.inject({url:'/api/claude-chat/'+b.id+'/metadata',headers:f.headers});assert.equal(after.statusCode,200,after.body);
  assert.equal(f.chats.length,2);assert.equal(f.chats[1].calls.filter(c=>c.message).length,0);
 }finally{await f.cleanup();}
});

test('concurrent Claude ensure calls for one session share the same starting worker',async()=>{
 const ready=deferred(),f=await multiFixture(ready.promise);const pending:Promise<any>[]=[];
 try{
  const s=f.claude();pending.push(f.claudeChats.ensure(s.id));await until(()=>f.chats.length===1);
  pending.push(f.claudeChats.ensure(s.id));await new Promise(r=>setTimeout(r,10));assert.equal(f.chats.length,1);
  ready.resolve();const [first,second]=await Promise.all(pending);assert.equal(first,second);assert.equal(f.chats[0].calls.length,0);
 }finally{ready.resolve();await Promise.allSettled(pending);await f.cleanup();}
});
