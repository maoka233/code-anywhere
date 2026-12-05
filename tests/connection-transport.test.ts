import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server/app.js';
import {fixture,until} from './helpers.js';

type Frame={event:string;data:any;id?:number};
async function openStream(f:Awaited<ReturnType<typeof fixture>>,path:string){
 const address=f.app.server.address();
 assert(address&&typeof address!=='string');
 const frames:Frame[]=[];let buffer='',status=0,ended=false;
 const req=request({hostname:'127.0.0.1',port:address.port,path,headers:f.headers});
 const ready=new Promise<void>((resolve,reject)=>{
  req.once('error',reject);
  req.once('response',res=>{
   status=res.statusCode||0;res.setEncoding('utf8');
   res.on('data',chunk=>{
    buffer+=chunk;
    let at:number;
    while((at=buffer.indexOf('\n\n'))>=0){
     const raw=buffer.slice(0,at);buffer=buffer.slice(at+2);
     const event=raw.match(/^event: (.*)$/m)?.[1];
     if(event){const data=raw.match(/^data: (.*)$/m)?.[1]||'{}',id=raw.match(/^id: (\d+)$/m)?.[1];frames.push({event,data:JSON.parse(data),...(id?{id:Number(id)}:{})});}
    }
   });
   res.on('end',()=>{ended=true;});res.on('error',()=>{ended=true;});
   resolve();
  });
 });
 req.end();await ready;
 return {frames,get status(){return status;},get ended(){return ended;},close(){req.destroy();}};
}

test('scoped SSE filters before replay limits, preserves common events and ordered checkpoints',async()=>{
 const f=await fixture();let stream:Awaited<ReturnType<typeof openStream>>|undefined;
 try{
  const cursor=f.store.cursor();
  // More than the old global replay bound must not reset an unrelated engine.
  for(let i=0;i<2050;i++)f.events.publish(randomUUID(),null,'pi',{index:i});
  const accountId=randomUUID();
  f.events.publish(null,null,'agy_accounts_changed',{id:accountId},true);
  f.events.publish(null,null,'claude_sessions_changed',{id:'other'},true);
  f.events.publish(null,null,'workspaces_changed',{id:f.ws.id},true);
  const high=f.store.cursor();
  await f.app.listen({host:'127.0.0.1',port:0});
  stream=await openStream(f,'/api/events?engine=agy&cursor='+cursor);
  assert.equal(stream.status,200);
  await until(()=>stream!.frames.some(x=>x.event==='heartbeat'));
  assert.equal(stream.frames.some(x=>x.event==='reset'),false);
  assert.deepEqual(stream.frames.filter(x=>x.event==='update').map(x=>x.data.type),['agy_accounts_changed','workspaces_changed']);
  const checkpoint=stream.frames.find(x=>x.event==='heartbeat')!;
  assert.equal(checkpoint.data.cursor,high);assert.equal(checkpoint.id,high);
  assert.equal(stream.frames.at(-1)?.event,'heartbeat');
  // Live traffic follows the same scope. A later common event is the marker
  // proving all preceding writes were observed, without a timing-only assertion.
  f.events.publish(null,null,'pi',{privateToPi:true},true);
  f.events.publish(null,null,'claude_chat',{privateToClaude:true},true);
  f.events.publish(null,null,'agy_chat',{patches:[]},true);
  f.events.publish(null,null,'workspace_deleted',{id:'marker'},true);
  const last=f.store.cursor();
  await until(()=>stream!.frames.some(x=>x.event==='update'&&x.data.seq===last));
  assert.deepEqual(stream.frames.filter(x=>x.event==='update').map(x=>x.data.type),['agy_accounts_changed','workspaces_changed','agy_chat','workspace_deleted']);
 }finally{stream?.close();await f.close();}
});

test('Pi scoped and legacy unscoped streams remain compatible without leaking other engine traffic',async()=>{
 const f=await fixture();const streams:Awaited<ReturnType<typeof openStream>>[]=[];
 try{
  const cursor=f.store.cursor();
  f.events.publish(null,null,'agy_accounts_changed',{},true);
  f.events.publish(null,null,'claude_chat',{},true);
  f.events.publish(null,null,'pi',{type:'agent_settled'},true);
  f.events.publish(null,null,'config_changed',{},true);
  // The real Claude catalog reacts to config changes in a microtask.
  await Promise.resolve();
  const high=f.store.cursor();await f.app.listen({host:'127.0.0.1',port:0});
  const pi=await openStream(f,'/api/events?engine=pi&cursor='+cursor);streams.push(pi);
  const legacy=await openStream(f,'/api/events?cursor='+cursor);streams.push(legacy);
  await until(()=>streams.every(s=>s.frames.some(x=>x.event==='heartbeat')));
  assert.deepEqual(pi.frames.filter(x=>x.event==='update').map(x=>x.data.type),['pi','config_changed']);
  assert.deepEqual(legacy.frames.filter(x=>x.event==='update').map(x=>x.data.type),['agy_accounts_changed','claude_chat','pi','config_changed','claude_sessions_changed']);
  assert.equal(pi.frames.find(x=>x.event==='heartbeat')!.data.cursor,high);
  const resumed=await openStream(f,'/api/events?engine=pi&cursor='+high);streams.push(resumed);
  await until(()=>resumed.frames.some(x=>x.event==='heartbeat'));
  assert.deepEqual(resumed.frames.filter(x=>x.event==='update'),[]);
  assert.equal((await f.app.inject({url:'/api/events?engine=invalid',headers:f.headers})).statusCode,400);
  assert.equal((await f.app.inject('/api/events?engine=agy')).statusCode,401);
 }finally{for(const stream of streams)stream.close();await f.close();}
});

test('out-of-range SSE cursor still requests authoritative reset rather than skipping history',async()=>{
 const f=await fixture();let stream:Awaited<ReturnType<typeof openStream>>|undefined;
 try{
  await f.app.listen({host:'127.0.0.1',port:0});
  stream=await openStream(f,'/api/events?engine=agy&cursor=900000000');
  await until(()=>stream!.ended);
  assert.deepEqual(stream.frames.map(x=>x.event),['reset']);
 }finally{stream?.close();await f.close();}
});

test('Pi pulse is authenticated and lightweight, ignores unrelated activity and reconciles the real terminal run',async()=>{
 const f=await fixture();try{
  const s=await f.session(),path='/api/sessions/'+s.id+'/pulse';
  assert.equal((await f.app.inject(path)).statusCode,401);
  const first=await f.app.inject({url:path,headers:f.headers});assert.equal(first.statusCode,200);
  const initial=first.json();
  assert.equal(initial.sessionId,s.id);assert.equal(initial.latestRunId,null);assert.equal(initial.latestRunState,null);
  assert.ok(first.body.length<400);assert.equal(f.instances.length,0);
  f.events.publish(randomUUID(),null,'agy_chat',{patches:[]},true);
  assert.deepEqual((await f.app.inject({url:path,headers:f.headers})).json(),initial);
  await f.manager.command(s.id,{operation_id:'connection-pulse-fixture',type:'prompt',message:'fixture only'});
  await until(()=>f.instances.some(x=>x.calls.some(c=>c.type==='prompt')));
  const running=(await f.app.inject({url:path,headers:f.headers})).json();
  assert.equal(running.latestRunState,'running');assert.ok(running.cursor>initial.cursor);
  f.instances[0].finish();
  await until(()=>f.store.run(running.latestRunId)?.state==='completed');
  const complete=(await f.app.inject({url:path,headers:f.headers})).json();
  assert.equal(complete.latestRunId,running.latestRunId);assert.equal(complete.latestRunState,'completed');
  assert.ok(complete.cursor>running.cursor);
  assert.equal(f.instances[0].calls.filter(c=>c.type==='prompt').length,1);
  assert.equal((await f.app.inject({url:'/api/sessions/'+randomUUID()+'/pulse',headers:f.headers})).statusCode,404);
 }finally{await f.close();}
});

test('service worker update URLs bypass browser and CDN caches while the interface shell stays reusable',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pa-worker-cache-')),web=join(dir,'dist','web');
 mkdirSync(join(web,'assets'),{recursive:true});
 writeFileSync(join(web,'index.html'),'<!doctype html><title>Isolated shell</title>');
 writeFileSync(join(web,'sw.js'),'// isolated worker fixture');
 writeFileSync(join(web,'appearance-init.js'),'// isolated appearance fixture');
 writeFileSync(join(web,'assets','test-AbcD1234.js'),'// immutable fixture');
 writeFileSync(join(web,'assets','not-fingerprinted.js'),'// ordinary fixture');
 let host:Awaited<ReturnType<typeof createApp>>|undefined;
 try{
  host=await createApp({root:dir,dataDir:join(dir,'data'),port:4317},()=>{throw Error('Static response checks must not start a native worker');});
  await host.app.ready();
  for(const url of ['/sw.js','/sw.js?v=ad14a90b72e2b6ef','/sw.js?v=previous-version']){
   const response:{statusCode:number;body:string;headers:{[key:string]:unknown}}=await host.app.inject(url);assert.equal(response.statusCode,200);assert.equal(response.body,'// isolated worker fixture');
   assert.match(String(response.headers['cache-control']),/no-store/);assert.match(String(response.headers['cache-control']),/max-age=0/);
   assert.equal(response.headers['cloudflare-cdn-cache-control'],'no-store');
  }
  for(const url of ['/','/appearance-init.js']){
   const response:{statusCode:number;body:string;headers:{[key:string]:unknown}}=await host.app.inject(url);assert.equal(response.statusCode,200);assert.equal(response.headers['cache-control'],'no-cache');
  }
  const immutable=await host.app.inject('/assets/test-AbcD1234.js');assert.equal(immutable.statusCode,200);assert.match(String(immutable.headers['cache-control']),/max-age=31536000, immutable/);
  const ordinary=await host.app.inject('/assets/not-fingerprinted.js');assert.equal(ordinary.statusCode,200);assert.doesNotMatch(String(ordinary.headers['cache-control']),/immutable/);
 }finally{await host?.app.close();rmSync(dir,{recursive:true,force:true});}
});

