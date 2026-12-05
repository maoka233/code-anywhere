import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const ORIGIN='https://anywhere.test',CURRENT='pi-anywhere-shell-v9';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
type WorkerRequest={url:string;method:string;mode:string;headers?:Headers};
type Fetcher=(request:WorkerRequest,init?:RequestInit)=>Promise<Response>;
const html=(text:string,status=200)=>new Response(text,{status,headers:{'Content-Type':'text/html; charset=utf-8'}});
const script=(text:string)=>new Response(text,{headers:{'Content-Type':'text/javascript; charset=utf-8'}});
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
function deferred<T>(){let resolve!:(value:T)=>void,reject!:(error:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

function harness(fetcher:Fetcher=async()=>{throw Error('Unexpected network request');}){
 const handlers=new Map<string,(event:any)=>void>(),storage=new Map<string,Map<string,Response>>();
 const fetches:Array<{url:string;signal:AbortSignal|null|undefined}>=[],deleted:string[]=[];
 let now=0,serial=0,claims=0;
 const timers=new Map<number,{at:number;fn:()=>void}>();
 const key=(input:string|WorkerRequest)=>new URL(typeof input==='string'?input:input.url,ORIGIN).href;
 const open=async(name:string)=>{
  let entries=storage.get(name);if(!entries){entries=new Map();storage.set(name,entries);}const data=entries;
  return {match:async(input:string|WorkerRequest)=>data.get(key(input))?.clone(),
   put:async(input:string|WorkerRequest,response:Response)=>{await response.clone().arrayBuffer();data.set(key(input),response.clone());},
   addAll:async()=>{throw Error('Install prefetch is outside these fetch-policy tests');}};
 };
 const caches={open,keys:async()=>[...storage.keys()],delete:async(name:string)=>{deleted.push(name);return storage.delete(name);}};
 runInNewContext(source,{
  self:{location:{origin:ORIGIN},addEventListener:(name:string,fn:(event:any)=>void)=>handlers.set(name,fn),clients:{claim:async()=>{claims++;}},skipWaiting:async()=>{}},
  caches,URL,Response,AbortController,
  fetch:(request:WorkerRequest,init?:RequestInit)=>{fetches.push({url:key(request),signal:init?.signal});return fetcher(request,init);},
  setTimeout:(fn:()=>void,ms:number)=>{const id=++serial;timers.set(id,{at:now+ms,fn});return id;},
  clearTimeout:(id:number)=>timers.delete(id),
 });
 return {
  fetches,deleted,storage,claims:()=>claims,
  seed:async(path:string,response:Response,name=CURRENT)=>{await(await open(name)).put(path,response);},
  read:async(path:string,name=CURRENT)=>(await open(name)).match(path),
  async advance(ms:number){const end=now+ms;for(;;){const next=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;timers.delete(next[0]);next[1].fn();await tick();}now=end;await tick();},
  activate(){const waits:Promise<unknown>[]=[];handlers.get('activate')!({waitUntil:(p:Promise<unknown>)=>waits.push(p)});return Promise.all(waits);},
  dispatch(path:string,options:Partial<WorkerRequest>={}){
   let response:Promise<Response>|undefined;const waits:Promise<unknown>[]=[];
   const request={url:key(path),method:'GET',mode:'cors',...options};
   handlers.get('fetch')!({request,respondWith:(p:Promise<Response>)=>{response=Promise.resolve(p);},waitUntil:(p:Promise<unknown>)=>waits.push(Promise.resolve(p))});
   return {response,done:()=>Promise.all(waits)};
  }
 };
}

test('a cached hashed interface asset is reused without any network fetch',async()=>{
 const h=harness();await h.seed('/assets/index-A1b2C3d4.js',script('cached bundle'));
 const event=h.dispatch('/assets/index-A1b2C3d4.js');
 assert.equal(await(await event.response!).text(),'cached bundle');await event.done();assert.equal(h.fetches.length,0);
});
test('activation retains previous hashed chunks needed by cached shells and open tabs',async()=>{
 const h=harness();await h.seed('/assets/ClaudeChatApp-Old12345.js',script('old chunk'),'pi-anywhere-shell-v8');
 await h.activate();assert.equal(h.claims(),1);assert.deepEqual(h.deleted,[]);
 const event=h.dispatch('/assets/ClaudeChatApp-Old12345.js');assert.equal(await(await event.response!).text(),'old chunk');assert.equal(h.fetches.length,0);
});
test('a stalled navigation returns a cached shell after three seconds and refreshes it in the background',async()=>{
 const network=deferred<Response>(),h=harness(()=>network.promise);await h.seed('/',html('saved shell'));
 const event=h.dispatch('/antigravity',{mode:'navigate'});let returned=false;void event.response!.then(()=>{returned=true;});
 await h.advance(2999);assert.equal(returned,false);await h.advance(1);
 assert.equal(await(await event.response!).text(),'saved shell');assert.equal(h.fetches.length,1);
 network.resolve(html('fresh shell'));await event.done();
 assert.equal(await(await h.read('/antigravity'))!.text(),'fresh shell');
});
test('background navigation refresh is aborted at its deadline without replacing a good cached shell',async()=>{
 const h=harness((_request,init)=>new Promise((_resolve,reject)=>{init!.signal!.addEventListener('abort',()=>reject(init!.signal!.reason),{once:true});}));
 await h.seed('/',html('saved shell'));const event=h.dispatch('/claude',{mode:'navigate'});
 await h.advance(3000);assert.equal(await(await event.response!).text(),'saved shell');
 await h.advance(12000);await event.done();assert.equal(h.fetches[0].signal?.aborted,true);
 assert.equal(await(await h.read('/'))!.text(),'saved shell');assert.equal(await h.read('/claude'),undefined);
});
test('a first navigation with no cached shell keeps waiting for its actual network response',async()=>{
 const network=deferred<Response>(),h=harness(()=>network.promise),event=h.dispatch('/',{mode:'navigate'});
 let returned=false;void event.response!.then(()=>{returned=true;});
 await h.advance(3000);assert.equal(returned,false);network.resolve(html('first real shell'));
 assert.equal(await(await event.response!).text(),'first real shell');await event.done();assert.equal(h.fetches.length,1);
});
test('API, non-GET, cross-origin, credential-bearing and unhashed unknown resources bypass the worker',()=>{
 const h=harness();
 for(const [path,options]of [
  ['/api/events',{}],['/api',{mode:'navigate'}],['/api/agy-chat/a/snapshot',{mode:'navigate'}],
  ['/',{method:'POST',mode:'navigate'}],['https://other.test/assets/index-A1b2C3d4.js',{}],
  ['/?pair=example-code',{mode:'navigate'}],['/assets/index-A1b2C3d4.js?token=example',{}],
  ['/assets/not-fingerprinted.js',{}],['/private/report',{mode:'navigate'}],
  ['/assets/index-A1b2C3d4.js',{headers:new Headers({Authorization:'Bearer fixture-only'})}],
 ] as Array<[string,Partial<WorkerRequest>]>)assert.equal(h.dispatch(path,options).response,undefined,path);
 assert.equal(h.fetches.length,0);assert.equal(h.storage.size,0);
});
test('network failures use a saved shell but never invent success for an uncached first visit',async()=>{
 const h=harness(async()=>{throw Error('network unavailable');});await h.seed('/',html('saved shell'));
 const cached=h.dispatch('/agy',{mode:'navigate'});assert.equal(await(await cached.response!).text(),'saved shell');await cached.done();
 const first=harness(async()=>{throw Error('network unavailable');}),miss=first.dispatch('/',{mode:'navigate'});
 await assert.rejects(miss.response!,/network unavailable/);await miss.done();assert.equal(await first.read('/'),undefined);
});
test('HTTP failures and HTML masquerading as hashed JavaScript never pollute the interface cache',async()=>{
 const h=harness(async()=>html('gateway failed',503));await h.seed('/',html('good shell'));
 const event=h.dispatch('/claude',{mode:'navigate'});assert.equal(await(await event.response!).text(),'good shell');await event.done();
 assert.equal(await h.read('/claude'),undefined);assert.equal(await(await h.read('/'))!.text(),'good shell');
 const invalid=harness(async()=>html('unexpected HTML fallback')),asset=invalid.dispatch('/assets/index-A1b2C3d4.js');
 assert.equal(await(await asset.response!).text(),'unexpected HTML fallback');await asset.done();
 assert.equal(await invalid.read('/assets/index-A1b2C3d4.js'),undefined);
});
test('unhashed appearance initialization remains network-first and private responses are not cached',async()=>{
 const h=harness(async()=>script('fresh appearance'));await h.seed('/appearance-init.js',script('old appearance'));
 const event=h.dispatch('/appearance-init.js');assert.equal(await(await event.response!).text(),'fresh appearance');await event.done();assert.equal(h.fetches.length,1);
 const privatePage=harness(async()=>new Response('private',{headers:{'Content-Type':'text/html','Cache-Control':'private, no-store'}}));
 const navigation=privatePage.dispatch('/',{mode:'navigate'});assert.equal(await(await navigation.response!).text(),'private');await navigation.done();assert.equal(await privatePage.read('/'),undefined);
});
