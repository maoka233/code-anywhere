import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {LiveSync,type EventStream,type SyncReason} from '../web/live-sync.js';
import {authFailureState} from '../web/connection-auth.js';
import {piNeedsReconcile,type PiPulse} from '../shared/pi-live-sync.js';
import type {Snapshot} from '../shared/types.js';
class Stream implements EventStream {
  onopen:(()=>void)|null=null;onerror:(()=>void)|null=null;closed=false;
  listeners=new Map<string,(event:any)=>void>();
  addEventListener(name:string,handler:(event:any)=>void){this.listeners.set(name,handler);}
  close(){this.closed=true;}
  emit(name:string,data:any={}){this.listeners.get(name)?.({data:JSON.stringify(data)});}
}
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
async function until(check:()=>boolean){for(let i=0;i<100;i++){if(check())return;await delay(2);}assert.ok(check(),'condition did not settle');}
test('authenticated stream opens independently of a slow initial snapshot',async()=>{
 const read=deferred(),source=new Stream(),states:string[]=[];
 const live=new LiveSync({createStream:()=>source,sync:()=>read.promise,state:s=>states.push(s),update:()=>{}});
 try{live.start();source.onopen?.();assert.equal(states.at(-1),'online');assert.equal(source.closed,false);read.resolve();await delay(1);assert.equal(states.at(-1),'online');}finally{read.resolve();live.stop();}
});
test('foreground lifecycle bursts retain a healthy source and coalesce reconciliation',async()=>{
 const streams:Stream[]=[],states:string[]=[];let reads=0,now=0;
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{reads++;},state:s=>states.push(s),update:()=>{},now:()=>now});
 try{live.start();streams[0].onopen?.();await delay(1);now=10;live.resume();live.resume();live.resume();await delay(1);assert.equal(streams.length,1);assert.equal(streams[0].closed,false);assert.equal(reads,2);assert.deepEqual(states,['connecting','online']);}finally{live.stop();}
});
test('failed HTTP reconciliation does not downgrade or close a healthy event stream',async()=>{
 const streams:Stream[]=[],states:string[]=[];let reads=0;
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{reads++;throw new TypeError('transient read failure');},state:s=>states.push(s),update:()=>{}});
 try{live.start();streams[0].onopen?.();await delay(1);live.resume();await delay(1);streams[0].emit('heartbeat');assert.ok(reads>=2);assert.equal(streams.length,1);assert.equal(streams[0].closed,false);assert.equal(states.at(-1),'online');}finally{live.stop();}
});
test('silent CONNECTING has a deadline while repeated resume keeps one attempt',async()=>{
 const streams:Stream[]=[];let now=0;
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{},state:()=>{},update:()=>{},now:()=>now,connectTimeoutMs:20,watchdogMs:3,retryMs:3,random:()=>0.5});
 try{live.start();now=10;live.resume();live.resume();assert.equal(streams.length,1);now=30;await until(()=>streams.length===2);assert.equal(streams[0].closed,true);assert.equal(streams[1].closed,false);}finally{live.stop();}
});
test('hidden tabs stop reads and new retries, then resume a single stream',async()=>{
 const streams:Stream[]=[];let visible=true,reads=0;
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{reads++;},state:()=>{},update:()=>{},visible:()=>visible,watchdogMs:3,pollMs:4,retryMs:3,random:()=>0.5});
 try{live.start();streams[0].onopen?.();await delay(1);visible=false;live.pause();const before=reads;streams[0].onerror?.();await delay(20);assert.equal(reads,before);assert.equal(streams.length,1);visible=true;live.resume();live.resume();assert.equal(streams.length,2);assert.ok(reads>before);}finally{live.stop();}
});
test('browser offline prevents reconnect reads and opens until online returns',async()=>{
 const streams:Stream[]=[],states:string[]=[];let online=true,reads=0;
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{reads++;},state:s=>states.push(s),update:()=>{},online:()=>online,watchdogMs:3,pollMs:4,retryMs:3});
 try{live.start();streams[0].onopen?.();await delay(1);online=false;live.offline();const before=reads;live.resume();await delay(15);assert.equal(reads,before);assert.equal(streams.length,1);assert.equal(states.at(-1),'offline');online=true;live.resume();assert.equal(streams.length,2);streams[1].onopen?.();assert.equal(states.at(-1),'online');}finally{live.stop();}
});
test('reset waits for a fresh snapshot before reopening with a lower cursor',async()=>{
 const old=deferred(),fresh=deferred(),streams:Stream[]=[],opened:number[]=[],reasons:SyncReason[]=[];let cursor=99,updates=0;
 const live=new LiveSync({createStream:()=>{opened.push(cursor);const s=new Stream();streams.push(s);return s;},sync:async reason=>{reasons.push(reason);if(reasons.length===1)await old.promise;else if(reason==='reset'){await fresh.promise;cursor=7;}},reset:()=>{cursor=0;},state:()=>{},update:()=>{updates++;},retryMs:3,watchdogMs:3,random:()=>0.5});
 try{live.start();streams[0].onopen?.();streams[0].emit('reset');await delay(10);assert.deepEqual(opened,[99]);old.resolve();await until(()=>reasons.includes('reset'));await delay(10);assert.deepEqual(opened,[99]);fresh.resolve();await until(()=>streams.length===2);assert.deepEqual(opened,[99,7]);streams[0].emit('update',{seq:101});assert.equal(updates,0);}finally{old.resolve();fresh.resolve();live.stop();}
});
test('old stream error cannot close its replacement or change its state',async()=>{
 const streams:Stream[]=[],states:string[]=[];
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:async()=>{},state:s=>states.push(s),update:()=>{},retryMs:3,random:()=>0.5});
 try{live.start();streams[0].onopen?.();streams[0].onerror?.();await until(()=>streams.length===2);streams[1].onopen?.();streams[0].onerror?.();streams[0].emit('reset');assert.equal(streams[1].closed,false);assert.equal(states.at(-1),'online');}finally{live.stop();}
});
test('stopping during a snapshot prevents late callbacks reopening the stream',async()=>{
 const read=deferred(),streams:Stream[]=[],states:string[]=[];
 const live=new LiveSync({createStream:()=>{const s=new Stream();streams.push(s);return s;},sync:()=>read.promise,state:s=>states.push(s),update:()=>{},retryMs:3});
 live.start();streams[0].onopen?.();streams[0].emit('reset');live.stop();const count=states.length;read.resolve();await delay(15);streams[0].onopen?.();streams[0].onerror?.();assert.equal(streams.length,1);assert.equal(states.length,count);
});
test('EventSource construction errors enter bounded asynchronous recovery',async()=>{
 let attempts=0;const live=new LiveSync({createStream:()=>{attempts++;throw Error('unavailable');},sync:async()=>{},state:()=>{},update:()=>{},retryMs:3,random:()=>0.5});
 try{assert.doesNotThrow(()=>live.start());assert.equal(attempts,1);await until(()=>attempts===2);assert.equal(attempts,2);}finally{live.stop();}
});
test('heartbeat checkpoints only advance the transport observer and validate cursors',async()=>{
 const source=new Stream(),checkpoints:number[]=[],updates:any[]=[];
 const live=new LiveSync({createStream:()=>source,sync:async()=>{},state:()=>{},update:e=>updates.push(e),checkpoint:n=>checkpoints.push(n)});
 try{live.start();source.onopen?.();source.emit('heartbeat',{cursor:42});source.emit('heartbeat',{cursor:-1});source.emit('heartbeat',{cursor:Number.MAX_SAFE_INTEGER+1});source.emit('heartbeat',{});assert.deepEqual(checkpoints,[42]);assert.deepEqual(updates,[]);source.emit('update',{seq:43});assert.equal(updates.length,1);}finally{live.stop();}
});
test('catalog change subscriptions share guarded transport without treating heartbeat as changes',async()=>{
 const source=new Stream(),updates:any[]=[];
 const live=new LiveSync({createStream:()=>source,eventName:'change',sync:async()=>{},state:()=>{},update:e=>updates.push(e)});
 try{live.start();source.onopen?.();source.emit('change',{id:'one'});source.emit('heartbeat');source.emit('update',{id:'other-endpoint'});assert.deepEqual(updates,[{id:'one'}]);}finally{live.stop();}
});
test('authentication read failures reach a read-only recheck hook while stopped sources stay inert',async()=>{
 const source=new Stream(),errors:unknown[]=[];const expired=Object.assign(new Error('expired'),{status:401});
 const live=new LiveSync({createStream:()=>source,sync:async()=>{throw expired;},state:()=>{},update:()=>{},readError:error=>errors.push(error)});
 try{live.start();source.onopen?.();await until(()=>errors.length===1);assert.equal(errors[0],expired);live.stop();source.onopen?.();source.onerror?.();await delay(2);assert.equal(errors.length,1);}finally{live.stop();}
});
test('only explicit 401 requires pairing; failed networks and servers remain uncertain',()=>{
 assert.equal(authFailureState({status:401}),'unpaired');
 for(const error of [new TypeError('fetch failed'),new Error('timeout'),{status:503},{status:403},null])assert.equal(authFailureState(error),'unreachable');
});
test('Pi compares the rendered cursor and latest run, preserving historical branch views',()=>{
 const pulse:PiPulse={sessionId:'s',cursor:12,sessionUpdatedAt:100,latestRunId:'latest',latestRunState:'completed'};
 const view={session:{id:'s',updated_at:100},cursor:12,runs:[{id:'latest',state:'completed'}],run:{id:'historical-branch',state:'failed'}} as unknown as Snapshot;
 assert.equal(piNeedsReconcile(pulse,view),false);assert.equal(piNeedsReconcile({...pulse,cursor:13},view),true);assert.equal(piNeedsReconcile({...pulse,latestRunState:'running'},view),true);assert.equal(piNeedsReconcile({...pulse,sessionUpdatedAt:101},view),true);assert.equal(piNeedsReconcile({...pulse,sessionId:'other'},view),false);assert.equal(piNeedsReconcile(pulse,null),true);
});
