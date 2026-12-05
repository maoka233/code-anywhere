/** Authenticated browser regression; isolated drivers, no owner data or model calls. */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {chromium,webkit,type BrowserContext,type Page} from '@playwright/test';
import {createApp} from '../server/app.js';
import {newPairCode} from '../server/auth.js';
import {FakeRpc,until} from '../tests/helpers.js';
import {FakeChatDriver} from '../tests/claude-chat-helper.js';
import {FakeAgyDriver} from '../tests/agy-helper.js';

const dir=mkdtempSync(join(tmpdir(),'pa-concurrency-ui-'));
const root=resolve(process.env.CA_RELEASE_ROOT||'.');
const engine=process.env.CA_UI_BROWSER==='webkit'?'webkit':'chromium';
const evidence=resolve(process.env.CA_UI_EVIDENCE||'.wb-agy-20261004/concurrency-history-20261130/ui-'+engine);
mkdirSync(evidence,{recursive:true});
const createHost:typeof createApp=process.env.CA_RELEASE_ROOT
 ?(await import(pathToFileURL(join(root,'dist/server/app.js')).href)).createApp:createApp;
const pi:FakeRpc[]=[],claude:FakeChatDriver[]=[],agy:FakeAgyDriver[]=[];
const ctx=await createHost({root,dataDir:dir,port:4471,defaultProvider:'fixture',defaultModel:'fixture-model',maxActive:4},
 (_c,_cwd,path)=>{const d=new FakeRpc(path);pi.push(d);return d;},
 value=>{const d=new FakeChatDriver(value);claude.push(d);return d;},
 value=>{const d=new FakeAgyDriver(value);agy.push(d);return d;});
await ctx.app.listen({port:4471,host:'127.0.0.1'});
const origin='http://127.0.0.1:4471';
const pair=newPairCode(ctx.store,ctx.config);
const paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'Isolated concurrency browser fixture'}});
assert.equal(paired.statusCode,200,paired.body);
const cookie=paired.cookies[0],headers={origin,cookie:cookie.name+'='+cookie.value},ws=ctx.store.workspaces()[0];
async function createPi(title:string){
 const response=await ctx.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id:ws.id,title}});
 assert.equal(response.statusCode,200,response.body);return response.json();
}
const a=await createPi('并行会话 A'),b=await createPi('并行会话 B');
const profile=ctx.claudeChats.connections.save({name:'fixture',baseUrl:'https://fixture.invalid',apiKey:'fixture-only',model:'fixture'});
const c=ctx.claudeChats.create({id:randomUUID(),workspace_id:ws.id,profile_id:profile.id,title:'并行 Claude'});
const d=ctx.agyChats.create({id:randomUUID(),workspace_id:ws.id,title:'并行 Antigravity'});
const browser=await(engine==='webkit'?webkit:chromium).launch(engine==='chromium'
 ?{channel:process.platform==='darwin'?'chrome':undefined,headless:true}:{headless:true});
const contexts:BrowserContext[]=[],errors:string[]=[],checks:string[]=[];
const pass=(label:string)=>{checks.push(label);console.log('PASS',label);};
async function open(route:string,key:string,id:string):Promise<Page>{
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:900}});
 contexts.push(context);await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);
 await context.addInitScript('globalThis.__name = (value) => value;');
 await context.addInitScript(({key,id})=>localStorage.setItem(key,id),{key,id});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/agy-chat/*/model-controls',route=>route.fulfill({json:{model:'fixture',state:'ready',adjustable:false,current:'auto',available:[],observedAt:Date.now()}}));
 await page.route('**/api/agy/status',route=>route.fulfill({json:{installed:true,version:'fixture',protocolReady:true,authentication:'verified',executable:'/fixture/agy',models:[{value:'fixture',label:'Fixture'}],efforts:[],capabilities:{streamJson:true,nativeResume:true,images:false,fileRewind:false,hookBridge:'observed'}}}));
 await page.goto(origin+route);return page;
}
async function send(page:Page,label:string,button:string,text:string){
 await page.getByLabel(label,{exact:true}).fill(text);
 await page.getByRole('button',{name:button,exact:true}).click();
}
const promptCount=()=>pi.reduce((n,d)=>n+d.calls.filter(c=>c.type==='prompt').length,0)
 +claude.reduce((n,d)=>n+d.calls.filter(c=>c.message).length,0)+agy.reduce((n,d)=>n+d.sent.length,0);
try {
 const pa=await open('/','pa.active',a.id),pb=await open('/','pa.active',b.id);
 await send(pa,'消息','发送消息','fixture parallel A');
 await pa.getByRole('button',{name:'停止',exact:true}).waitFor();
 await send(pb,'消息','发送消息','fixture parallel B');
 await until(()=>ctx.manager.currentRun(a.id)?.state==='running'&&ctx.manager.currentRun(b.id)?.state==='running',10000);
 assert.equal(pi.filter(d=>d.calls.some(c=>c.type==='prompt')).length,2);
 assert.equal(await pb.getByText('同一工作区正在执行其他任务，已排队。',{exact:true}).count(),0);
 pass('Two Pi conversations in one workspace execute together before either settles');
 const pc=await open('/claude','pa.chat.active',c.id);
 await send(pc,'发送给 Claude 的消息','发送 Claude 消息','fixture parallel Claude');
 await pc.getByRole('button',{name:'停止 Claude 当前任务',exact:true}).waitFor({timeout:15000});
 const pd=await open('/antigravity','pa.agy.active',d.id);
 await send(pd,'发送给 Antigravity 的消息','发送 Antigravity 消息','fixture parallel Antigravity');
 await pd.getByRole('button',{name:'停止 Antigravity 当前任务',exact:true}).waitFor({timeout:15000});
 await until(()=>claude.some(x=>x.calls.some(c=>c.message))&&agy.some(x=>x.sent.length>0),10000);
 assert.equal(ctx.manager.currentRun(a.id)?.state,'running');assert.equal(ctx.manager.currentRun(b.id)?.state,'running');
 pass('Claude and Antigravity start while both Pi conversations are still active in the same workspace');
 const before=promptCount();assert.equal(before,4);
 await pb.reload();await pb.getByRole('button',{name:'停止',exact:true}).waitFor();
 assert.equal(promptCount(),before);
 pass('Reloading an active conversation restores its run without replaying input');
 await pa.getByRole('button',{name:'停止',exact:true}).click();
 await until(()=>ctx.store.runs(a.id)[0].state==='cancelled',10000);
 assert.equal(ctx.manager.currentRun(b.id)?.state,'running');
 assert.equal(ctx.claudeChats.snapshot(c.id).run?.state,'running');
 assert.equal(ctx.agyChats.snapshot(d.id).run?.state,'running');
 assert.equal(promptCount(),before);
 pass('Stopping one conversation leaves the other three running with one input each');
 await pb.setViewportSize({width:390,height:844});
 await pb.screenshot({path:join(evidence,'parallel-pi-mobile.png')});
 assert.equal(await pb.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
 await pd.setViewportSize({width:390,height:844});
 await pd.screenshot({path:join(evidence,'parallel-agy-mobile.png')});
 assert.equal(await pd.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
 pass('The concurrent run views fit a 390px mobile viewport');
 const runningPi=pi.find(value=>value.path===ctx.store.session(b.id)!.pi_path)!;runningPi.finish();
 await until(()=>!ctx.manager.currentRun(b.id));
 claude.find(value=>value.ctx.session.id===c.id)!.emit({type:'result',subtype:'success',is_error:false,result:'fixture done'});
 const agyD=agy.find(value=>value.ctx.session.id===d.id)!;agyD.text();agyD.result();
 await until(()=>ctx.claudeChats.snapshot(c.id).run?.state==='completed'&&ctx.agyChats.snapshot(d.id).run?.state==='completed',10000);
 assert.equal(promptCount(),before);assert.deepEqual(errors,[]);
 pass('Each remaining conversation reaches its own terminal state with no duplicate task and no browser errors');
 writeFileSync(join(evidence,'report.json'),JSON.stringify({browser:engine,checks,errors,prompts:promptCount(),scope:'Actual authenticated HTTP/SSE and candidate UI with isolated deterministic native driver fixtures; no owner data, no production model request, viewport emulation rather than physical phone'},null,2)+'\n');
} catch(error) {
 for(let i=0;i<contexts.length;i++)for(const page of contexts[i].pages())await page.screenshot({path:join(evidence,'failure-'+i+'.png')}).catch(()=>{});
 writeFileSync(join(evidence,'failure.json'),JSON.stringify({error:String(error),checks,errors},null,2)+'\n');throw error;
} finally {
 await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});
}
