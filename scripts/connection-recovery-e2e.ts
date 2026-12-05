/**
 * Real loopback HTTP/SSE and browser recovery against an isolated host.
 * All three native drivers are fakes; no owner state or model requests are used.
 * Run against a built candidate with CA_RELEASE_ROOT, CA_UI_BROWSER=chromium|webkit,
 * CA_CONN_PORT (default 4481), and CA_UI_EVIDENCE (or CA_CONN_EVIDENCE).
 */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {chromium,webkit,type Browser,type BrowserContext,type Page,type Route} from '@playwright/test';
import {createApp} from '../server/app.js';
import {newPairCode} from '../server/auth.js';
import {FakeRpc,until} from '../tests/helpers.js';
import {FakeChatDriver} from '../tests/claude-chat-helper.js';
import {FakeAgyDriver} from '../tests/agy-helper.js';

type Engine='pi'|'claude'|'agy';
type Box={x:number;y:number;width:number;height:number};
type Geometry={scroll:Box;composer:Box;input:Box;header:Box;status:Box;headerContainsStatus:boolean;overflow:number};
type Metrics={constructed:number;opened:number;closed:number;updates:number;markerUpdates:number};
type Spec={name:Engine;route:string;key:string;id:string;input:string;send:string;stop:string;scroll:string;composer:string;header:string;snapshot:string;pulse:string;probe:string;answer:string};
type Fixture={spec:Spec;context:BrowserContext;page:Page;wire:{sse:number;streams:Record<string,number>;mutations:string[];pulse:number;snapshot:number;pendingReads:Set<any>}};
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return{promise,resolve};}
async function bounded<T>(promise:Promise<T>,label:string,ms=12000):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' timed out')),ms);})]);}
 finally{clearTimeout(timer);}
}
async function eventually(check:()=>Promise<boolean>,label:string,ms=12000){
 const untilAt=Date.now()+ms;
 while(Date.now()<untilAt){if(await check())return;await pause(50);}
 throw new Error(label+' timed out');
}
const browserName=process.env.CA_CONN_BROWSER||process.env.CA_UI_BROWSER||'chromium';
assert(['chromium','chrome','webkit'].includes(browserName),'CA_UI_BROWSER must be chromium, chrome or webkit');
const kind=browserName==='webkit'?'webkit':'chromium',port=Number(process.env.CA_CONN_PORT||4481);
assert(Number.isInteger(port)&&port>1024&&port<65536,'CA_CONN_PORT must be a non-privileged TCP port');
const root=resolve(process.env.CA_RELEASE_ROOT||'.'),origin='http://127.0.0.1:'+port;
const evidence=resolve(process.env.CA_CONN_EVIDENCE||process.env.CA_UI_EVIDENCE||'.wb-agy-20261004/connectivity-20261201/'+kind);
mkdirSync(evidence,{recursive:true});
const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-connection-e2e-')));
const pi:FakeRpc[]=[],claude:FakeChatDriver[]=[],agy:FakeAgyDriver[]=[];
const contexts:BrowserContext[]=[],fixtures:Fixture[]=[],checks:string[]=[],errors:any[]=[];
const applicationErrors:any[]=[],nativePageErrors:any[]=[],requestFailures:any[]=[],serverDrops:any[]=[],expectedNetworkDiagnostics:any[]=[];
const report:any={at:new Date().toISOString(),kind,compiled:!!process.env.CA_RELEASE_ROOT,port,viewport:{width:390,height:844},scope:'isolated fake native drivers, real HTTP/SSE, emulated viewport',checks,errors,applicationErrors,nativePageErrors,requestFailures,serverDrops,expectedNetworkDiagnostics,pages:{},serviceWorker:{status:'not-run'}};
let host:Awaited<ReturnType<typeof createApp>>|undefined,browser:Browser|undefined;
let slowNavigationArmed=false,slowNavigationStarted=0,slowNavigationCompleted=0;
let originUnavailable=false,droppedRequests=0;
const offlineFault=kind==='webkit'?'origin-socket-drop':'browser-context-offline';
function assertNoApplicationErrors(){
 errors.splice(0);expectedNetworkDiagnostics.splice(0);
 const allowed=new Set(['/api/workspaces','/api/sessions','/api/sessions?archived=true']);
 for(const error of nativePageErrors){
  const prefix='/127.0.0.1:'+port,suffix=' due to access control checks.';
  const path=error.message.startsWith(prefix)&&error.message.endsWith(suffix)?error.message.slice(prefix.length,-suffix.length):'';
  const related=requestFailures.filter(f=>f.engine==='service-worker'&&f.url===origin+path&&f.method==='GET'&&Math.abs(f.at-error.at)<5000);
  const drop=serverDrops.find(d=>d.path===path&&d.method==='GET'&&Math.abs(d.at-error.at)<5000);
  const cancelled=related.find(f=>/cancel|abort/i.test(f.reason));
  const expected=kind==='webkit'&&error.engine==='service-worker'&&allowed.has(path)&&applicationErrors.length===0&&related.length>0&&(drop||cancelled);
  if(expected)expectedNetworkDiagnostics.push({...error,path,reason:drop?'fixture-origin-socket-drop':'document-reload-cancelled-read',requestFailure:related[0],serverDrop:drop});
  else errors.push(error);
 }
 assert.deepEqual(applicationErrors,[],'The page emitted an ErrorEvent or unhandled promise rejection');
 assert.deepEqual(errors,[],'Unexpected browser pageerror diagnostics');
}
const pass=(label:string)=>{checks.push(label);console.log('PASS '+label);};
const prompts=()=>({pi:pi.reduce((n,d)=>n+d.calls.filter(c=>c.type==='prompt').length,0),claude:claude.reduce((n,d)=>n+d.calls.filter(c=>'message' in c).length,0),agy:agy.reduce((n,d)=>n+d.sent.length,0)});
const oneEach=()=>assert.deepEqual(prompts(),{pi:1,claude:1,agy:1},'native prompt count changed');
async function metrics(f:Fixture):Promise<Metrics>{return f.page.evaluate(()=>(window as any).__connectionFixture.metrics);}
async function wake(page:Page){await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('pageshow'));document.dispatchEvent(new Event('visibilitychange'));});}
async function online(f:Fixture){await f.page.locator('.connection-status[data-state="online"][data-visible="false"]').waitFor({state:'attached',timeout:15000});}
async function settleReads(f:Fixture){
 await f.page.getByText(f.spec.answer,{exact:true}).waitFor({timeout:12000});
 await eventually(async()=>{
  if(f.wire.pendingReads.size)return false;
  await f.page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  return f.wire.pendingReads.size===0;
 },'initial interface reads finish before the next independent navigation fault');
}
async function geometry(f:Fixture):Promise<Geometry>{
 return f.page.evaluate(({scroll,composer,header,input})=>{
  const box=(selector:string)=>{const el=document.querySelector(selector);if(!el)throw new Error('Missing fixture layout selector '+selector);const r=el.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
  const status=document.querySelector('.connection-status'),head=document.querySelector(header);
  return{scroll:box(scroll),composer:box(composer),input:box(input),header:box(header),status:box('.connection-status'),headerContainsStatus:!!status&&!!head&&head.contains(status),overflow:Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-innerWidth};
 },{scroll:f.spec.scroll,composer:f.spec.composer,header:f.spec.header,input:f.spec.composer+' textarea'});
}
function stableGeometry(before:Geometry,after:Geometry,name:string){
 let max=0;
 for(const area of ['scroll','composer','input','header'] as const)for(const key of ['x','y','width','height'] as const)max=Math.max(max,Math.abs(before[area][key]-after[area][key]));
 assert(max<=1.5,name+' layout moved by '+max.toFixed(2)+'px during the connection notice');
 assert(after.headerContainsStatus,name+' connection status must remain inside its titlebar');
 assert(after.status.width<=40&&after.status.height<=40,name+' connection indicator is larger than a small titlebar control');
 assert(after.overflow<=1,name+' has horizontal page overflow');
 return Number(max.toFixed(3));
}
async function layout(f:Fixture){
 assert.equal(await f.page.locator('.connection-banner').count(),0,f.spec.name+' rendered a large connection banner');
 const value=await geometry(f);
 const announcement=await f.page.locator('.connection-status>.sr-only').evaluate(element=>{const box=element.getBoundingClientRect(),style=getComputedStyle(element);return{width:box.width,height:box.height,position:style.position,overflow:style.overflow,clipPath:style.clipPath};});
 assert(announcement.width<=1&&announcement.height<=1&&announcement.position==='absolute'&&announcement.overflow==='hidden'&&announcement.clipPath==='inset(50%)',f.spec.name+' screen-reader announcement leaked into the visible header');
 assert(value.headerContainsStatus,f.spec.name+' connection status is not in its titlebar');
 assert(value.overflow<=1,f.spec.name+' overflows a 390px viewport');
 return value;
}
function emitClaude(driver:FakeChatDriver,text:string,id:string){
 driver.emit({type:'stream_event',event:{type:'message_start',message:{id}}});
 driver.emit({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text',text:''}}});
 driver.emit({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text}}});
 driver.emit({type:'assistant',uuid:'block-'+id,message:{id,content:[{type:'text',text}]}});
 driver.emit({type:'stream_event',event:{type:'message_stop'}});
}
function emitProbe(f:Fixture){
 const s=f.spec;
 if(s.name==='pi')pi.find(d=>d.path===host!.store.session(s.id)!.pi_path)!.message({role:'assistant',content:[{type:'text',text:s.probe}],timestamp:Date.now()});
 if(s.name==='claude')emitClaude(claude.find(d=>d.ctx.session.id===s.id)!,s.probe,'probe-'+s.id);
 if(s.name==='agy')agy.find(d=>d.ctx.session.id===s.id)!.text(s.probe);
}
async function delayedSnapshot(f:Fixture){
 const ready=deferred(),release=deferred();let held=0,routeError:unknown;
 const matcher=(url:URL)=>url.origin===origin&&url.pathname===f.spec.snapshot;
 const handler=async(route:Route)=>{
  try{
   held++;
   const response=await route.fetch({timeout:12000}),body=await response.body();
   assert.equal(response.status(),200,'Initial snapshot must be a real successful HTTP response');
   assert.equal(body.includes(Buffer.from(f.spec.probe)),false,'Captured snapshot unexpectedly includes the future fixture event');
   ready.resolve();await release.promise;await route.fulfill({response,body});
  }catch(error){routeError=error;ready.resolve();await route.abort().catch(()=>{});}
 };
 await f.page.route(matcher,handler);
 try{
  await f.page.reload({waitUntil:'domcontentloaded'});
  await bounded(ready.promise,f.spec.name+' initial snapshot capture');
  if(routeError)throw routeError;
  await online(f);
  await f.page.evaluate(marker=>{(window as any).__connectionFixture.marker=marker;},f.spec.probe);
  emitProbe(f);
  await eventually(async()=>(await metrics(f)).markerUpdates>0,f.spec.name+' SSE arrives before snapshot');
  assert.equal(held,1,f.spec.name+' duplicated its initial snapshot while it was still pending');
  release.resolve();
  await f.page.getByText(f.spec.probe,{exact:true}).waitFor({timeout:10000});
  assert.equal(await f.page.getByText(f.spec.probe,{exact:true}).count(),1,f.spec.name+' duplicated the queued event');
  assert.equal(held,1,f.spec.name+' masked the initial queue with a second snapshot');
  oneEach();
  report.pages[f.spec.name].initialSnapshot={heldResponses:held,sseArrivedFirst:true,messageRenderedOnce:true};
 }finally{release.resolve();await f.page.unroute(matcher,handler);}
 pass(f.spec.name+': an event received before the initial snapshot is rendered once');
}
async function pulseFailure(f:Fixture){
 const before={wire:f.wire.sse,...await metrics(f)};let injected=0,successful=0;
 const matcher=(url:URL)=>url.origin===origin&&url.pathname===f.spec.pulse;
 const handler=async(route:Route)=>{
  if(!injected){injected++;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic read failure'})});}
  else await route.continue();
 };
 const onResponse=(response:any)=>{if(new URL(response.url()).pathname===f.spec.pulse&&response.status()===200)successful++;};
 f.page.on('response',onResponse);await f.page.route(matcher,handler);
 try{
  await pause(1100);await wake(f.page);
  await eventually(async()=>injected===1,f.spec.name+' injected pulse failure');
  await pause(200);await online(f);
  assert.equal(f.wire.sse,before.wire,f.spec.name+' reopened SSE after a failed HTTP read');
  assert.equal((await metrics(f)).constructed,before.constructed,f.spec.name+' replaced a healthy EventSource');
  await pause(1100);await wake(f.page);
  await eventually(async()=>successful>0,f.spec.name+' successful read after one failed pulse');
  await online(f);
  const states=await f.page.evaluate(()=>(window as any).__connectionStates as string[]);
  assert(states.every(state=>state==='online'),f.spec.name+' downgraded healthy SSE because an HTTP read failed');
  assert.equal(f.wire.sse,before.wire,f.spec.name+' recreated SSE while resuming');
  assert.equal((await metrics(f)).constructed,before.constructed,f.spec.name+' recreated an EventSource while resuming');
  report.pages[f.spec.name].pulseFailure={injected,successfulFollowupReads:successful,sseUnchanged:true};
 }finally{f.page.off('response',onResponse);await f.page.unroute(matcher,handler);}
 pass(f.spec.name+': a single pulse failure preserves healthy SSE and recovers on the next read');
}
async function snapshotScreenshot(page:Page,name:string){
 try{await page.screenshot({path:join(evidence,name+'.png'),timeout:10000});}catch(error){report.screenshotErrors??=[];report.screenshotErrors.push({name,message:String((error as Error).message).slice(0,300)});}
}
try{
 const createHost:typeof createApp=process.env.CA_RELEASE_ROOT?(await import(pathToFileURL(join(root,'dist/server/app.js')).href)).createApp:createApp;
 host=await createHost({root,dataDir:dir,port,defaultProvider:'fixture',defaultModel:'fixture-model',maxActive:3},
  (_config,_cwd,path)=>{const d=new FakeRpc(path);pi.push(d);return d;},
  value=>{const d=new FakeChatDriver(value);claude.push(d);return d;},
  value=>{const d=new FakeAgyDriver(value);agy.push(d);return d;});
 // One controlled slow navigation exercises the real service worker's deadline.
 host.app.addHook('onRequest',async(request,reply)=>{
  if(originUnavailable){droppedRequests++;serverDrops.push({at:Date.now(),path:request.url,method:request.method});reply.hijack();request.raw.socket.destroy();return reply;}
  if(slowNavigationArmed&&request.method==='GET'&&request.url==='/'){
   slowNavigationArmed=false;slowNavigationStarted++;await pause(6500);
   reply.header('X-Fixture-Shell-Probe','late-navigation');slowNavigationCompleted++;
  }
 });
 await host.app.listen({port,host:'127.0.0.1'});
 const pair=newPairCode(host.store,host.config);
 const paired=await host.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'Isolated connection recovery fixture'}});
 assert.equal(paired.statusCode,200,'Isolated pairing failed');
 const cookie=paired.cookies[0];assert(cookie,'Isolated pairing cookie missing');
 const headers={origin,cookie:cookie.name+'='+cookie.value},workspace=host.store.workspaces()[0];
 assert(workspace.path.startsWith(dir+'/'),'Fixture workspace must be inside its private data directory');
 const created=await host.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id:workspace.id,title:'连接验证 Pi'}});
 assert.equal(created.statusCode,200,'Isolated Pi session creation failed');const p=created.json();
 const profile=host.claudeChats.connections.save({name:'fixture',baseUrl:'https://fixture.invalid',apiKey:'fixture-only',model:'fixture'});
 const c=host.claudeChats.create({id:randomUUID(),workspace_id:workspace.id,profile_id:profile.id,title:'连接验证 Claude'});
 const a=host.agyChats.create({id:randomUUID(),workspace_id:workspace.id,title:'连接验证 AGY'});
 const specs:Spec[]=[
  {name:'pi',route:'/',key:'pa.active',id:p.id,input:'消息',send:'发送消息',stop:'停止',scroll:'.scroll-area',composer:'.composer-wrap',header:'.topbar',snapshot:'/api/sessions/'+p.id+'/snapshot',pulse:'/api/sessions/'+p.id+'/pulse',probe:'Fixture queued Pi event',answer:'Fixture completed'},
  {name:'claude',route:'/claude',key:'pa.chat.active',id:c.id,input:'发送给 Claude 的消息',send:'发送 Claude 消息',stop:'停止 Claude 当前任务',scroll:'.cc-scroll',composer:'.cc-composer-wrap',header:'.cc-header',snapshot:'/api/claude-chat/'+c.id+'/snapshot',pulse:'/api/claude-chat/'+c.id+'/pulse',probe:'Fixture queued Claude event',answer:'Fixture completed Claude'},
  {name:'agy',route:'/antigravity',key:'pa.agy.active',id:a.id,input:'发送给 Antigravity 的消息',send:'发送 Antigravity 消息',stop:'停止 Antigravity 当前任务',scroll:'.cc-scroll',composer:'.cc-composer-wrap',header:'.cc-header',snapshot:'/api/agy-chat/'+a.id+'/snapshot',pulse:'/api/agy-chat/'+a.id+'/pulse',probe:'Fixture queued AGY event',answer:'Fixture answer'}
 ];
 browser=await(kind==='webkit'?webkit:chromium).launch(kind==='chromium'?{channel:process.platform==='darwin'?'chrome':undefined,headless:true}:{headless:true});
 async function open(spec:Spec,serviceWorkers:'allow'|'block'='block'):Promise<Fixture>{
  const context=await browser!.newContext({serviceWorkers,viewport:{width:390,height:844}});contexts.push(context);
  await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);
  await context.exposeBinding('__connectionApplicationError',(_source:any,event:any)=>{applicationErrors.push({engine:serviceWorkers==='allow'?'service-worker':spec.name,at:Date.now(),stage:report.serviceWorker.stage||'engine-recovery',...event});});
  await context.addInitScript([
   'globalThis.__name = value => value;',
   'window.addEventListener("error",event=>{void window.__connectionApplicationError({kind:"error",message:String(event.message),stack:String(event.error?.stack||"")}).catch(()=>{});});',
   'window.addEventListener("unhandledrejection",event=>{void window.__connectionApplicationError({kind:"unhandledrejection",message:String(event.reason?.message||event.reason),stack:String(event.reason?.stack||"")}).catch(()=>{});});',
   'window.__connectionFixture = {marker:"", metrics:{constructed:0,opened:0,closed:0,updates:0,markerUpdates:0}};',
   'const OriginalEventSource=window.EventSource;',
   'window.EventSource=class extends OriginalEventSource {',
   ' constructor(url,init){super(url,init);const fixture=window.__connectionFixture;fixture.metrics.constructed++;this.addEventListener("open",()=>fixture.metrics.opened++);',
   '  for(const name of ["update","change"])this.addEventListener(name,event=>{fixture.metrics.updates++;if(fixture.marker&&String(event.data).includes(fixture.marker))fixture.metrics.markerUpdates++;});}',
   ' close(){window.__connectionFixture.metrics.closed++;super.close();}',
   '};'
  ].join('\n'));
  await context.addInitScript(({key,id,origin})=>{if(location.origin!==origin)return;if(!sessionStorage.getItem('connection-fixture-initialized')){localStorage.setItem(key,id);localStorage.setItem('pa.sidebarCollapsed','1');sessionStorage.setItem('connection-fixture-initialized','1');}},{key:spec.key,id:spec.id,origin});
  const page=await context.newPage(),wire={sse:0,streams:{} as Record<string,number>,mutations:[] as string[],pulse:0,snapshot:0,pendingReads:new Set<any>()};
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>nativePageErrors.push({engine:serviceWorkers==='allow'?'service-worker':spec.name,at:Date.now(),stage:report.serviceWorker.stage||'engine-recovery',name:error.name,message:error.message.slice(0,1500),stack:String(error.stack||'').slice(0,3000)}));
  page.on('requestfailed',request=>requestFailures.push({engine:serviceWorkers==='allow'?'service-worker':spec.name,at:Date.now(),stage:report.serviceWorker.stage||'engine-recovery',url:request.url(),method:request.method(),reason:request.failure()?.errorText||''}));
  page.on('requestfinished',request=>wire.pendingReads.delete(request));
  page.on('requestfailed',request=>wire.pendingReads.delete(request));
  page.on('request',request=>{
   const url=new URL(request.url());if(url.origin!==origin)return;const path=url.pathname;
   let stream='';
   if(path==='/api/events')stream='global:'+String(url.searchParams.get('engine'));
   else if(path==='/api/claude-chat/changes')stream='claude-catalog';
   else if(/^\/api\/claude-chat\/[^/]+\/events$/.test(path))stream='claude-session';
   if(stream){wire.sse++;wire.streams[stream]=(wire.streams[stream]||0)+1;}
   else if(path.startsWith('/api/')&&request.method()==='GET')wire.pendingReads.add(request);
   if(path===spec.pulse)wire.pulse++;if(path===spec.snapshot)wire.snapshot++;
   if(path.startsWith('/api/')&&!['GET','HEAD','OPTIONS'].includes(request.method()))wire.mutations.push(request.method()+' '+path.replace(spec.id,':id'));
  });
  if(serviceWorkers==='block'){
   await page.route('**/api/agy-chat/*/model-controls',route=>route.fulfill({json:{model:'fixture',state:'ready',adjustable:false,current:'auto',available:[],observedAt:Date.now()}}));
   await page.route('**/api/agy/status',route=>route.fulfill({json:{installed:true,version:'fixture',protocolReady:true,authentication:'verified',executable:'/fixture/agy',models:[{value:'fixture',label:'Fixture'}],efforts:[],capabilities:{streamJson:true,nativeResume:true,images:false,fileRewind:false,hookBridge:'observed'}}}));
  }
  await page.goto(origin+spec.route,{waitUntil:'domcontentloaded'});
  const value={spec,context,page,wire};await online(value);await page.getByLabel(spec.input,{exact:true}).waitFor();return value;
 }
 for(const spec of specs){
  const f=await open(spec);fixtures.push(f);report.pages[spec.name]={};
  await f.page.getByLabel(spec.input,{exact:true}).fill('Fixture connection recovery '+spec.name);
  await f.page.getByRole('button',{name:spec.send,exact:true}).click();
  await f.page.getByRole('button',{name:spec.stop,exact:true}).waitFor({timeout:15000});
 }
 await until(()=>prompts().pi===1&&prompts().claude===1&&prompts().agy===1,12000);
 oneEach();pass('Each engine received exactly one synthetic prompt through the browser');
 for(const f of fixtures)await delayedSnapshot(f);
 const initialLayouts:Record<string,Geometry>={},writeBaselines:Record<string,number>={};
 await Promise.all(fixtures.map(async f=>{
  await online(f);
  await f.page.getByLabel(f.spec.input,{exact:true}).fill('Draft stays local '+f.spec.name);
  await f.page.evaluate(()=>{
   const w=window as any,element=document.querySelector('.connection-status')!;
   w.__connectionStates=[element.getAttribute('data-state')];
   new MutationObserver(()=>w.__connectionStates.push(element.getAttribute('data-state'))).observe(element,{attributes:true,attributeFilter:['data-state']});
  });
  initialLayouts[f.spec.name]=await layout(f);writeBaselines[f.spec.name]=f.wire.mutations.length;
 }));
 for(const f of fixtures){
  const streams=Object.keys(f.wire.streams);
  assert.deepEqual(streams.sort(),f.spec.name==='claude'?['claude-catalog','claude-session']:['global:'+f.spec.name],'Unexpected SSE scope for '+f.spec.name);
 }
 const healthyBefore=await Promise.all(fixtures.map(async f=>({wire:f.wire.sse,constructed:(await metrics(f)).constructed})));
 await Promise.all(fixtures.map(f=>wake(f.page)));await pause(350);
 for(let i=0;i<fixtures.length;i++){
  const f=fixtures[i];await online(f);
  assert.equal(f.wire.sse,healthyBefore[i].wire,f.spec.name+' focus/pageshow/visible reopened SSE');
  assert.equal((await metrics(f)).constructed,healthyBefore[i].constructed,f.spec.name+' lifecycle wake replaced EventSource');
  report.pages[f.spec.name].healthyResume={sseRequests:f.wire.sse,eventSources:(await metrics(f)).constructed,unchanged:true};
 }
 pass('Healthy focus, pageshow and visible events keep all existing SSE streams');
 await Promise.all(fixtures.map(f=>pulseFailure(f)));
 oneEach();
 const offlineAt=Date.now();
 await Promise.all(fixtures.map(async f=>{await f.context.setOffline(true);await f.page.evaluate(()=>window.dispatchEvent(new Event('offline')));}));
 await Promise.all(fixtures.map(f=>f.page.locator('.connection-status[data-visible="true"]').waitFor({timeout:11000})));
 assert(Date.now()-offlineAt>=5500,'The persistent offline notice appeared before its quiet interval');
 for(const f of fixtures){
  const state=await f.page.locator('.connection-status').getAttribute('data-state');assert(['offline','connecting'].includes(state||''));
  assert.equal(await f.page.getByLabel(f.spec.input,{exact:true}).inputValue(),'Draft stays local '+f.spec.name);
  const after=await layout(f),delta=stableGeometry(initialLayouts[f.spec.name],after,f.spec.name);
  report.pages[f.spec.name].offline={state,noticeAfterMs:Date.now()-offlineAt,maxLayoutDeltaPx:delta,draftPreserved:true};
  await snapshotScreenshot(f.page,f.spec.name+'-offline-390');
 }
 pass('After six seconds offline, the small titlebar notice keeps the conversation and composer geometry stable');
 pi.find(d=>d.path===host!.store.session(p.id)!.pi_path)!.finish();
 const cd=claude.find(d=>d.ctx.session.id===c.id)!;emitClaude(cd,specs[1].answer,'terminal-'+c.id);cd.emit({type:'result',subtype:'success',is_error:false,result:specs[1].answer});
 const ad=agy.find(d=>d.ctx.session.id===a.id)!;ad.text();ad.result();
 await until(()=>host!.store.runs(p.id)[0]?.state==='completed'&&host!.claudeChats.snapshot(c.id).run?.state==='completed'&&host!.agyChats.snapshot(a.id).run?.state==='completed',12000);
 for(const f of fixtures){
  assert.equal(await f.page.getByText(f.spec.answer,{exact:true}).count(),0,f.spec.name+' received the offline terminal unexpectedly');
  assert.equal(await f.page.getByLabel('任务结果与耗时',{exact:true}).count(),0,'Offline browser unexpectedly rendered terminal state');
 }
 oneEach();
 await Promise.all(fixtures.map(async f=>{await f.context.setOffline(false);await f.page.evaluate(()=>window.dispatchEvent(new Event('online')));}));
 for(const f of fixtures){
  await online(f);await f.page.getByText(f.spec.answer,{exact:true}).waitFor({timeout:18000});
  await f.page.getByLabel('任务结果与耗时',{exact:true}).waitFor();
  await f.page.getByRole('button',{name:f.spec.stop,exact:true}).waitFor({state:'hidden'});
  assert.equal(await f.page.getByText(f.spec.answer,{exact:true}).count(),1,f.spec.name+' duplicated the recovered terminal answer');
  assert.equal(await f.page.getByLabel(f.spec.input,{exact:true}).inputValue(),'Draft stays local '+f.spec.name);
  await layout(f);
  assert.deepEqual(f.wire.mutations.slice(writeBaselines[f.spec.name]),[],f.spec.name+' issued a mutation during read-only recovery');
  report.pages[f.spec.name].recovered={terminal:true,draftPreserved:true,mutationRequests:0,sseRequests:f.wire.sse,streamRequests:f.wire.streams,...await metrics(f)};
  await snapshotScreenshot(f.page,f.spec.name+'-recovered-390');
 }
 oneEach();pass('All three offline completions reconcile automatically, with drafts retained and zero recovery POSTs or prompt replays');
 assertNoApplicationErrors();pass('All three 390px pages have no horizontal overflow or JavaScript errors');
 for(const f of fixtures)await f.context.close();

 // A separate context verifies the real service worker; request routing above
 // intentionally blocks workers so HTTP fault injection cannot be bypassed.
 const sw=await open(specs[0],'allow'),swDraft='Draft survives cached shell';fixtures.push(sw);
 report.serviceWorker={status:'running',stage:'registration'};
 const supported=await sw.page.evaluate(()=>!!navigator.serviceWorker&&!!window.caches);
 assert(supported,'Service worker/Cache API is unavailable in this browser environment');
 await bounded(sw.page.evaluate(async()=>{await navigator.serviceWorker.ready;}),'service worker ready',15000);
 await eventually(()=>sw.page.evaluate(()=>!!navigator.serviceWorker.controller),'service worker controller',15000);
 const workerVersion=createHash('sha256').update(readFileSync(join(root,'dist/web/sw.js'))).digest('hex').slice(0,16);
 const registration=await sw.page.evaluate(async()=>{const r=await navigator.serviceWorker.ready;return{scriptURL:r.active?.scriptURL,scope:r.scope,updateViaCache:r.updateViaCache};});
 assert.equal(registration.scriptURL,origin+'/sw.js?v='+workerVersion,'Service worker must use its built content version');
 assert.equal(registration.scope,origin+'/');assert.equal(registration.updateViaCache,'none');
 report.serviceWorker.registration=registration;
 await sw.page.getByLabel(sw.spec.input,{exact:true}).fill(swDraft);
 report.serviceWorker.stage='prime-cache-reload';
 await sw.page.reload({waitUntil:'domcontentloaded'});await online(sw);
 assert.equal(await sw.page.getByLabel(sw.spec.input,{exact:true}).inputValue(),swDraft);
 await settleReads(sw);
 const cacheState=()=>sw.page.evaluate(async()=>{
  const paths:string[]=[];let lateNavigation=false;
  for(const name of await caches.keys()){
   const cache=await caches.open(name);
   for(const request of await cache.keys()){
    const path=new URL(request.url).pathname;paths.push(path);
    if(path==='/')lateNavigation||=(await cache.match(request))?.headers.get('X-Fixture-Shell-Probe')==='late-navigation';
   }
  }
  return{entries:paths.length,apiEntries:paths.filter(path=>path==='/api'||path.startsWith('/api/')).length,hashedAssets:paths.filter(path=>/^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$/i.test(path)),lateNavigation};
 });
 await eventually(async()=>{const state=await cacheState();return state.hashedAssets.some(path=>path.endsWith('.js'))&&state.hashedAssets.some(path=>path.endsWith('.css'));},'hashed interface assets cached');
 assert.equal((await cacheState()).apiEntries,0,'Service worker cached private API data');
 const swMutationBaseline=sw.wire.mutations.length;
 report.serviceWorker.stage='slow-navigation';
 slowNavigationArmed=true;const slowAt=Date.now();
 const slowResponse=await sw.page.reload({waitUntil:'domcontentloaded',timeout:12000});const fallbackMs=Date.now()-slowAt;
 assert(slowResponse?.fromServiceWorker(),'Slow navigation did not use the real service worker');
 assert.equal(slowNavigationStarted,1,'Slow navigation fixture was not reached');
 assert(fallbackMs>=2400&&fallbackMs<6000,'Cached shell did not satisfy the three-second navigation deadline: '+fallbackMs+'ms');
 await online(sw);
 await eventually(async()=>slowNavigationCompleted===1&&(await cacheState()).lateNavigation,'late navigation updates cached shell',12000);
 await settleReads(sw);
 report.serviceWorker.stage='offline-reload';report.serviceWorker.cacheBeforeOffline=await cacheState();report.serviceWorker.slowNavigationFallbackMs=fallbackMs;
 report.serviceWorker.networkFault=offlineFault;
 // Playwright 1.63 WebKit's Inspector offline emulation rejects even a literal
 // service-worker response (#42775). Drop real origin sockets instead, keeping
 // the actual Service Worker/CacheStorage navigation and HTTP-failure paths.
 const offlineReloadAt=Date.now();
 if(kind==='webkit')originUnavailable=true;else await sw.context.setOffline(true);
 const offlineResponse=await sw.page.reload({waitUntil:'domcontentloaded',timeout:12000});
 assert(offlineResponse?.fromServiceWorker(),'Unavailable-origin navigation did not use the real service worker');
 await sw.page.getByText('暂时连接不到 Mac，正在自动恢复连接。已有配对和草稿会保留。',{exact:true}).waitFor({timeout:12000});
 assert.equal(await sw.page.locator('.pair-page').count(),0,'A network failure incorrectly requested a new pairing');
 assert.equal(await sw.page.evaluate(id=>localStorage.getItem('pa.draft.'+id),p.id),swDraft);
 assert.equal(await sw.page.evaluate(()=>localStorage.getItem('pa.active')),p.id);
 assert.equal((await cacheState()).apiEntries,0);
 if(kind==='webkit')assert(droppedRequests>0,'The origin network fault was not exercised');
 const offlineReloadMs=Date.now()-offlineReloadAt;await snapshotScreenshot(sw.page,'service-worker-offline-390');
 report.serviceWorker.stage='online-recovery';
 if(kind==='webkit')originUnavailable=false;else await sw.context.setOffline(false);
 await sw.page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await online(sw);await sw.page.getByText(specs[0].answer,{exact:true}).waitFor({timeout:15000});
 assert.equal(await sw.page.getByLabel(sw.spec.input,{exact:true}).inputValue(),swDraft);
 assert.equal(await sw.page.evaluate(()=>localStorage.getItem('pa.active')),p.id);
 assert.deepEqual(sw.wire.mutations.slice(swMutationBaseline),[],'Service worker recovery caused a mutation');
 oneEach();await layout(sw);assertNoApplicationErrors();
 const finalCache=await cacheState();
 report.serviceWorker={status:'passed',registration,networkFault:offlineFault,droppedRequests,navigationFromServiceWorker:true,controlled:true,hashedAssets:finalCache.hashedAssets.length,cacheEntries:finalCache.entries,apiEntries:finalCache.apiEntries,slowNavigationFallbackMs:fallbackMs,lateResponseCached:finalCache.lateNavigation,offlineReloadMs,pairingRetained:true,draftPreserved:true,recoveryMutations:0};
 await snapshotScreenshot(sw.page,'service-worker-recovered-390');
 pass('The real service worker caches only the interface, falls back in three seconds, keeps late updates, and recovers an offline reload without pairing or prompt replay');
 report.status='passed';
}catch(error){
 report.status='failed';report.failure={message:String((error as Error).message||error).slice(0,2500),stack:String((error as Error).stack||'').slice(0,4500)};
 console.error('FAIL '+report.failure.message);
 for(let i=0;i<contexts.length;i++)for(const page of contexts[i].pages())if(!page.isClosed())await snapshotScreenshot(page,'context-'+i+'-failure');
 process.exitCode=1;
}finally{
 report.nativePrompts=prompts();
 for(const context of contexts)await context.close().catch(()=>{});
 if(browser)await browser.close().catch(()=>{});
 if(host)await host.app.close().catch(error=>{report.status='failed';report.cleanupError=String(error.message).slice(0,500);process.exitCode=1;});
 rmSync(dir,{recursive:true,force:true});
 report.finishedAt=new Date().toISOString();
 writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({status:report.status,kind,checks:checks.length,nativePrompts:report.nativePrompts,evidence}));
}
