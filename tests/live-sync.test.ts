import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {LiveSync,acceptSnapshot,type EventStream} from '../web/live-sync.js';
import {applyEvent,emptyProjection} from '../shared/projection.js';
class Stream implements EventStream {
  onopen:(()=>void)|null=null;onerror:(()=>void)|null=null;closed=false;
  listeners=new Map<string,(event:any)=>void>();
  addEventListener(name:string,handler:(event:any)=>void){this.listeners.set(name,handler);}
  close(){this.closed=true;}
  emit(name:string,data:any={}){this.listeners.get(name)?.({data:JSON.stringify(data)});}
}
test('broken SSE immediately synchronizes authoritative state without another task submission',async()=>{
  const streams:Stream[]=[],states:string[]=[],updates:any[]=[];let syncs=0;
  const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{syncs++;},state:s=>states.push(s),update:e=>updates.push(e),retryMs:10,watchdogMs:10,staleMs:500});
  try{live.start();streams[0].onopen?.();await delay(5);assert.equal(states.at(-1),'online');streams[0].onerror?.();await delay(5);assert.equal(streams[0].closed,true);assert.ok(syncs>=2);assert.equal(states.at(-1),'connecting');await delay(30);assert.equal(streams.length,2);streams[1].onopen?.();await delay(5);assert.equal(states.at(-1),'online');streams[0].emit('update',{seq:5});assert.equal(updates.length,0);streams[1].emit('update',{seq:6});assert.equal(updates.length,1);}finally{live.stop();}
});
test('silent half-open stream is closed by heartbeat watchdog',async()=>{
 const streams:Stream[]=[];let now=0;const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{},state:()=>{},update:()=>{},now:()=>now,staleMs:20,watchdogMs:5,retryMs:10});
 try{live.start();streams[0].onopen?.();await delay(5);now=15;streams[0].emit('heartbeat');now=30;await delay(10);assert.equal(streams[0].closed,false);now=40;await delay(15);assert.equal(streams[0].closed,true);}finally{live.stop();}
});
test('HTTP fallback continues while repeated SSE handshakes fail',async()=>{
 let syncs=0;const streams:Stream[]=[];const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{syncs++;},state:()=>{},update:()=>{},retryMs:100,watchdogMs:5,pollMs:8});
 try{live.start();streams[0].onerror?.();await delay(50);assert.ok(syncs>=3);}finally{live.stop();}
});
test('offline does not schedule requests, resume reconnects and resynchronizes',async()=>{
 let online=true,syncs=0;const streams:Stream[]=[];const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{syncs++;},state:()=>{},update:()=>{},online:()=>online,watchdogMs:5,retryMs:5});
 try{live.start();online=false;live.offline();const n=syncs;await delay(20);assert.equal(syncs,n);assert.equal(streams.length,1);online=true;live.resume();await delay(5);assert.equal(streams.length,2);assert.ok(syncs>n);}finally{live.stop();}
});
test('reset explicitly replaces old cursor and closed controller ignores late events',async()=>{
 const s=new Stream();let resets=0,updates=0;const live=new LiveSync({createStream:()=>s,sync:async()=>{},state:()=>{},update:()=>{updates++;},reset:()=>{resets++;},retryMs:50});
 live.start();s.emit('reset');assert.equal(resets,1);live.stop();s.emit('update');assert.equal(updates,0);
});
test('stale snapshot cannot revive a newer completed run',()=>{
 const done={session:{id:'s'},cursor:12,state:'failed'},stale={session:{id:'s'},cursor:10,state:'running'};
 assert.equal(acceptSnapshot(done,stale),done);assert.equal(acceptSnapshot(done,{...stale,cursor:14}).cursor,14);assert.equal(acceptSnapshot(done,{...stale,session:{id:'other'}}).session.id,'other');
});
test('replayed retry uses server time and shows bounded attempt count; settled clears retry',()=>{
 const p=emptyProjection();applyEvent(p,{type:'auto_retry_start',attempt:1,maxAttempts:1,delayMs:2000,errorMessage:'503'},1000);
 assert.equal(p.retry?.nextAt,3000);assert.equal(p.retry?.maxAttempts,1);applyEvent(p,{type:'agent_start'});assert.match(p.status,/1\/1/);applyEvent(p,{type:'agent_settled'});assert.equal(p.retry,undefined);
});
