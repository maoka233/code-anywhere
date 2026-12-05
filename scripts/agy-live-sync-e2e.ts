import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';import {pathToFileURL} from 'node:url';
import {chromium,webkit} from '@playwright/test';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';
import {FakeRpc} from '../tests/helpers.js';import {FakeChatDriver} from '../tests/claude-chat-helper.js';import {FakeAgyDriver} from '../tests/agy-helper.js';
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-sync-'))),root=resolve(process.env.AGY_RELEASE_ROOT||'.');
const kind=process.env.AGY_UI_BROWSER==='webkit'?'webkit':'chromium',broken=process.argv.includes('--expect-broken');
const createHost:typeof createApp=process.env.AGY_RELEASE_ROOT?(await import(pathToFileURL(join(root,'dist/server/app.js')).href)).createApp:createApp;
const drivers:FakeAgyDriver[]=[],host=await createHost({root,dataDir:join(dir,'data'),port:4469,defaultProvider:'fixture',defaultModel:'fixture'},(_c,_cwd,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>{const d=new FakeAgyDriver(c);drivers.push(d);return d;});
const wid=host.store.workspaces()[0].id;
await host.app.listen({host:'127.0.0.1',port:4469});const origin='http://127.0.0.1:4469';
const pair=newPairCode(host.store,host.config),paired=await host.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'isolated sync fixture'}}),cookie=paired.cookies[0];
const browser=await(kind==='webkit'?webkit:chromium).launch(kind==='chromium'?{channel:process.platform==='darwin'?'chrome':undefined,headless:true}:{headless:true});
const evidence=resolve('.wb-agy-20261004/evidence/live-sync-'+kind+(broken?'-baseline':''));mkdirSync(evidence,{recursive:true});const checks:string[]=[],errors:string[]=[];
const pass=(s:string)=>{checks.push(s);console.log('PASS',s);};
try{
 for(const mode of ['same-session','silent-stream','resume-visible'] as const){
  const session=host.agyChats.create({id:randomUUID(),workspace_id:wid,title:'同步验收 '+mode});
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);
  await context.addInitScript('globalThis.__name = value => value;');
  await context.addInitScript(id=>localStorage.setItem('pa.agy.active',id),session.id);
  await context.addInitScript(`window.__dropChat=false;window.__dropped=0;window.__sseCount=0;const Native=window.EventSource;window.EventSource=class extends Native{constructor(...args){super(...args);window.__sseCount++;}addEventListener(type,handler,options){if(type!=='update')return super.addEventListener(type,handler,options);return super.addEventListener(type,event=>{let data;try{data=JSON.parse(event.data);}catch{}if(window.__dropChat&&['agy_chat','agy_sessions_changed'].includes(data?.type)){window.__dropped++;return;}if(typeof handler==='function')handler.call(this,event);else handler?.handleEvent(event);},options);}};`);
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/agy/status',r=>r.fulfill({json:{installed:true,version:'fixture',protocolReady:true,models:[],efforts:['low','medium','high'],capabilities:{streamJson:true,nativeResume:true,images:false,fileRewind:false,hookBridge:'observed'}}}));
  await page.goto(origin+'/antigravity');const input=page.getByLabel('发送给 Antigravity 的消息',{exact:true});await input.waitFor();
  await page.getByRole('button',{name:'发送 Antigravity 消息',exact:true}).waitFor();await pause(350);
  await input.fill('你好（仅隔离模拟，不调用真实模型）');await page.getByRole('button',{name:'发送 Antigravity 消息',exact:true}).click();
  await page.getByRole('button',{name:'停止 Antigravity 当前任务',exact:true}).waitFor();await pause(250);
  const driver=drivers.find(d=>d.ctx.session.id===session.id)!;assert(driver);assert.equal(driver.sent.length,1);
  if(mode==='same-session'){
   await page.getByRole('button',{name:'打开 Antigravity 会话列表',exact:true}).click();
   await page.locator('button.session[aria-current="true"]').click();
  }else{
   await page.evaluate(()=>{(window as any).__dropChat=true;});
   if(mode==='resume-visible')await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
  }
  const answer='后台已完成：'+mode;driver.text(answer);driver.result();assert.equal(host.agyChats.snapshot(session.id).run!.state,'completed');
  if(mode==='resume-visible'){
   await pause(100);await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('pageshow'));});
  }
  if(broken){
   await pause(1300);assert.equal(await page.getByText(answer,{exact:true}).count(),0,'baseline unexpectedly already recovered');
   assert.equal(await page.getByRole('button',{name:'停止 Antigravity 当前任务',exact:true}).count(),1);
   pass('REPRODUCED '+mode+': server completed, browser stays waiting, no replay');
  }else{
   await page.getByText(answer,{exact:true}).waitFor({timeout:mode==='silent-stream'?18000:6000});
   await page.getByLabel('任务结果与耗时',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'停止 Antigravity 当前任务',exact:true}).count(),0);assert.equal(await page.getByText(answer,{exact:true}).count(),1);
   pass(mode+': terminal state and exact answer recovered without another send');
  }
  assert.equal(driver.sent.length,1);assert.equal(host.store.one<any>('SELECT count(*) n FROM agy_chat_runs WHERE session_id=?',session.id).n,1);
  await page.screenshot({path:join(evidence,mode+'-390.png')});
  await context.close();
 }
 assert.deepEqual(errors,[]);pass('zero browser JavaScript errors; fixtures only, zero real model requests');
 writeFileSync(join(evidence,'report.json'),JSON.stringify({at:new Date().toISOString(),kind,broken,checks,errors},null,2));
}finally{await browser.close();await host.app.close();rmSync(dir,{recursive:true,force:true});}
