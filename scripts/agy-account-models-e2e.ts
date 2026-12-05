import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';
import {chromium,webkit} from '@playwright/test';import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';
import {FakeRpc} from '../tests/helpers.js';import {FakeChatDriver} from '../tests/claude-chat-helper.js';import {FakeAgyDriver} from '../tests/agy-helper.js';
const root=resolve(process.env.AGY_RELEASE_ROOT||'.'),engine=process.env.AGY_UI_BROWSER==='webkit'?'webkit':'chromium';
const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-account-ui-'))),project=join(dir,'project');mkdirSync(project);
const createHost:typeof createApp=process.env.AGY_RELEASE_ROOT?(await import(pathToFileURL(join(root,'dist/server/app.js')).href)).createApp:createApp;
const drivers:FakeAgyDriver[]=[];const ctx=await createHost({root,dataDir:join(dir,'data'),port:4473},(_c,_cwd,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>{const driver=new FakeAgyDriver(c);drivers.push(driver);return driver;});
const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'模型与账号测试',project,Date.now());
const session=ctx.agyChats.create({id:randomUUID(),workspace_id:wid,title:'模型目录验收'}),time=Date.now();
const gemini={value:'gemini-pro',label:'Gemini Pro'},claude={value:'claude-sonnet',label:'Claude Sonnet'},limited={value:'gemini-limited',label:'Gemini Limited'};
function seed(label:string,models:any[],enabled=true,state='ready',error='',remaining=1){const id=randomUUID();ctx.store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,label,null,null,Number(enabled),100,state,JSON.stringify(error?{error}:{}),time);ctx.store.exec('INSERT INTO agy_account_observations VALUES(?,?)',id,JSON.stringify({models,modelsUpdatedAt:time,lastCheckedAt:time,lastSuccessAt:state==='ready'?time:undefined,nextRefreshAt:time+300000,...error?{failureKind:'restricted'}:{}}));for(const model of models)ctx.store.exec('INSERT INTO agy_account_quota VALUES(?,?,?,?,?,?)',id,model.value,'weekly',remaining,time+3600000,time);return id;}
const a=seed('账号 A',[gemini]),b=seed('账号 B',[claude]),c=seed('账号 C',[gemini],false,'error','官方资格检查 HTTP 403'),d=seed('账号 D',[limited],true,'ready','',0);
await ctx.app.listen({port:4473,host:'127.0.0.1'});const origin='http://127.0.0.1:4473';const pair=newPairCode(ctx.store,ctx.config),paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'Account catalogue fixture'}}),cookie=paired.cookies[0];
const browser=await(engine==='webkit'?webkit:chromium).launch(engine==='chromium'?{channel:process.platform==='darwin'?'chrome':undefined,headless:true}:{headless:true});
const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:900}});await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);await context.addInitScript('globalThis.__name=(value)=>value;');await context.addInitScript(id=>localStorage.setItem('pa.agy.active',id),session.id);
const page=await context.newPage(),checks:string[]=[],errors:string[]=[],evidence=resolve('.wb-agy-20261004/evidence/account-models-'+engine);mkdirSync(evidence,{recursive:true});page.on('pageerror',e=>errors.push(e.message));
// Only binary/version probing is stubbed. Account state, model aggregation,
// session selection and SSE run through the actual HTTP server/database.
await page.route('**/api/agy/status',route=>route.fulfill({json:{installed:true,version:'1.2.16-fixture',protocolReady:true,authentication:'not_checked',executable:'/fixture/agy',modelSource:'account_pool',models:ctx.agyChats.accounts.models(),efforts:['low','medium','high','xhigh','max'],capabilities:{streamJson:true,nativeResume:true,images:false,fileRewind:false,hookBridge:'unverified'}}}));
const pass=(text:string)=>{checks.push(text);console.log('PASS',text);};
const model=()=>page.getByLabel('Antigravity 模型',{exact:true}),account=()=>page.getByLabel('Antigravity 账号',{exact:true});
const options=()=>model().locator('option').evaluateAll(items=>items.map(e=>({value:(e as HTMLOptionElement).value,text:e.textContent,disabled:(e as HTMLOptionElement).disabled})));
async function waitValue(value:string){await page.waitForFunction(v=>(document.querySelector('select[aria-label="Antigravity 账号"]') as HTMLSelectElement)?.value===v,value);}
async function panel(){await page.getByRole('button',{name:'Antigravity 功能',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Antigravity 功能',exact:true});await dialog.getByRole('navigation',{name:'Antigravity 功能分类'}).getByRole('button',{name:'账号',exact:true}).click();await dialog.locator('.agy-account').first().waitFor();return dialog;}
try{
 await page.goto(origin+'/antigravity');await model().waitFor();await page.waitForFunction(()=>document.querySelector('select[aria-label="Antigravity 模型"] option[value="gemini-pro"]'));
 let values=await options();assert(values.some(x=>x.value==='gemini-pro'&&x.text?.includes('1 个账号可用')));assert(values.some(x=>x.value==='claude-sonnet'));assert(values.find(x=>x.value==='gemini-limited')?.disabled);assert(values.find(x=>x.value==='')?.text?.includes('由 agy 决定（未指定型号）'));assert.equal(await account().inputValue(),'');
 pass('auto mode lists the actual pooled model union, human labels and eligible counts; exhausted-only model is disabled');
 await account().selectOption(b);await waitValue(b);await page.waitForFunction(()=>!document.querySelector('select[aria-label="Antigravity 模型"] option[value="gemini-pro"]'));values=await options();assert(values.some(x=>x.value==='claude-sonnet'));assert(!values.some(x=>x.value==='gemini-pro'));assert.equal(ctx.agyChats.row(session.id).account_mode,'manual');
 await account().selectOption('');await waitValue('');await page.waitForFunction(()=>document.querySelector('select[aria-label="Antigravity 模型"] option[value="gemini-pro"]'));assert.equal(ctx.agyChats.row(session.id).account_mode,'auto');
 pass('manual account filters to its supported models, and switching back to auto restores the union');
 await model().selectOption('gemini-pro');await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('select[aria-label="Antigravity 模型"]')?.value==='gemini-pro');assert.equal(ctx.agyChats.row(session.id).model,'gemini-pro');
 await model().selectOption('');await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('select[aria-label="Antigravity 模型"]')?.value==='');
 let dialog=await panel();await dialog.getByText('官方资格检查 HTTP 403',{exact:true}).waitFor();assert((await dialog.innerText()).includes('下次自动检查'));assert((await dialog.innerText()).includes('不会擅自启用'));await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 // Simulate a checked recovery as data, not a model call. Disabled C stays off;
 // D's native bucket is restored and its model should become selectable via SSE.
 ctx.store.exec("UPDATE agy_accounts SET state='ready',data='{}' WHERE id=?",c);ctx.store.exec('UPDATE agy_account_quota SET remaining=1 WHERE account_id=?',d);ctx.agyChats.accounts.monitor.onChanged(d);
 await page.waitForFunction(()=>{const e=document.querySelector<HTMLOptionElement>('select[aria-label="Antigravity 模型"] option[value="gemini-limited"]');return e&&!e.disabled;});
 assert.equal(ctx.agyChats.accounts.get(c).enabled,false);values=await options();assert(values.find(x=>x.value==='gemini-pro')?.text?.includes('1 个账号可用'));
 pass('account recovery updates model availability without reload, but never reenables a user-disabled account');
 for(const size of [{width:1280,height:900},{width:390,height:844},{width:320,height:568}]){
  await page.setViewportSize(size);await page.waitForTimeout(200);assert(await page.evaluate(()=>document.documentElement.scrollWidth)<=size.width+1);
  dialog=await panel();await page.waitForTimeout(150);const box=await dialog.boundingBox();assert(box&&box.x>=0&&box.y>=0&&box.x+box.width<=size.width+1&&box.y+box.height<=size.height+1);
  const overflow=await dialog.locator('.agy-function-body').evaluate(e=>({client:e.clientWidth,scroll:e.scrollWidth}));assert(overflow.scroll<=overflow.client+1,JSON.stringify(overflow));
  await page.screenshot({path:join(evidence,'account-'+size.width+'.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  pass('account status, model list and composer fit '+size.width+'x'+size.height);
 }
 assert.equal(drivers.length,0);assert.deepEqual(errors,[]);pass('zero native model tasks and zero browser JavaScript errors');
 writeFileSync(join(evidence,'report.json'),JSON.stringify({at:new Date().toISOString(),engine,checks,errors,scope:'Real isolated HTTP/SQLite/SSE + account fixtures, version probe stub only; no actual OAuth/model execution.'},null,2));
}catch(e){await page.screenshot({path:join(evidence,'failure.png')});writeFileSync(join(evidence,'failure.json'),JSON.stringify({error:String(e),checks,errors},null,2));throw e;}
finally{await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
