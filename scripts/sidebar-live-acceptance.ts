/** Sidebar + unified composer acceptance using an isolated HTTP server and
 * deterministic RPC. Does not read production conversations or call a model. */
import assert from 'node:assert/strict';
import {chromium,webkit,type Page} from '@playwright/test';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server/app.js';
import {FakeRpc,until} from '../tests/helpers.js';
import {newPairCode} from '../server/auth.js';

const reserve=createServer();await new Promise<void>(r=>reserve.listen(0,'127.0.0.1',r));
const port=(reserve.address() as any).port;await new Promise<void>(r=>reserve.close(()=>r()));
const dir=mkdtempSync(join(tmpdir(),'pa-sidebar-live-')),instances:FakeRpc[]=[];
const ctx=await createApp({dataDir:dir,port,defaultProvider:'fixture',defaultModel:'fixture-model'},(_config,_cwd,path)=>{const r=new FakeRpc(path);instances.push(r);return r;});
await ctx.app.listen({host:'127.0.0.1',port});
const useWebKit=process.env.PI_UI_BROWSER==='webkit',origin=`http://127.0.0.1:${port}`;
const browser=useWebKit?await webkit.launch({headless:true}):await chromium.launch({channel:process.platform==='darwin'?'chrome':undefined,headless:true});
// Fault injection below must own the request path, rather than a registered
// service worker forwarding it. The installed-host smoke test keeps SW enabled.
const context=await browser.newContext({viewport:{width:1440,height:950},serviceWorkers:'block'});
await context.addInitScript('window.__name=(f)=>f;');
const page=await context.newPage();page.setDefaultTimeout(20000);
const out=join(ctx.config.root,'docs/evidence/sidebar-polish-20260923','independent',useWebKit?'webkit':'chrome');mkdirSync(out,{recursive:true});
const report:any={scope:'Isolated HTTP + FakeRpc in '+(useWebKit?'desktop WebKit':'Chrome')+'; viewport and touch emulation, not a physical iPhone or a real model.',state:'running',checks:[],metrics:[]};
const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
const pass=(name:string)=>{report.checks.push(name);console.log('PASS',name);};
let releaseStop:()=>void=()=>{};
async function modelReady(){await page.waitForFunction(()=>{const e=document.querySelector('select[aria-label="模型"]');return e&&!e.hasAttribute('disabled');});}
async function sidebar(open:boolean){const visible=await page.getByRole('button',{name:'打开会话列表',exact:true}).isVisible();if(!visible)return;if(open){if(!await page.locator('.app').evaluate(e=>e.classList.contains('sidebar-open')))await page.getByRole('button',{name:'打开会话列表',exact:true}).click();await page.waitForFunction(()=>Math.abs(document.querySelector('.sidebar')!.getBoundingClientRect().left)<.5);}else if(await page.locator('.app').evaluate(e=>e.classList.contains('sidebar-open')))await page.locator('.sidebar').getByRole('button',{name:'关闭会话列表',exact:true}).click();}
async function setTheme(target:Page,theme:string){await target.evaluate(async value=>{localStorage.setItem('pa.appearance',value);window.dispatchEvent(new StorageEvent('storage',{key:'pa.appearance',newValue:value}));void document.documentElement.offsetHeight;const finite=document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity);await Promise.all(finite.map(a=>a.finished.catch(()=>{})));await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));},theme);}
async function palette(target:Page){return target.evaluate(()=>{
 const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const paint=canvas.getContext('2d')!;
 const rgba=(color:string)=>{paint.clearRect(0,0,1,1);paint.fillStyle=color;paint.fillRect(0,0,1,1);return Array.from(paint.getImageData(0,0,1,1).data);};
 const composite=(back:number[],front:number[])=>[0,1,2].map(i=>front[i]*(front[3]/255)+back[i]*(1-front[3]/255)).concat(255);
 const background=(element:Element)=>{const ancestors:Element[]=[];let p:Element|null=element;while(p){ancestors.unshift(p);p=p.parentElement;}let value=[255,255,255,255];for(const parent of ancestors)value=composite(value,rgba(getComputedStyle(parent).backgroundColor));return value;};
 const lum=(rgb:number[])=>rgb.slice(0,3).map(c=>{const n=c/255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;}).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
 const selectors=['.session-row.is-active .session-title','.session-row.is-active .session-meta','.session-row:not(.is-active) .session-title','.session-row:not(.is-active) .session-meta','.sidebar .current-workspace strong','.sidebar .host-card small','.sidebar .history-tabs button[aria-selected=false]'];
 return selectors.map(selector=>{const e=document.querySelector(selector)!,s=getComputedStyle(e),bg=background(e),fg=composite(bg,rgba(s.color)),x=lum(fg),y=lum(bg);return {selector,color:s.color,background:bg,font:s.fontSize,weight:s.fontWeight,contrast:(Math.max(x,y)+.05)/(Math.min(x,y)+.05)};});
 });}
try{
 const pair=newPairCode(ctx.store,ctx.config),paired=await context.request.post(origin+'/api/pair',{headers:{origin},data:{code:pair.code}});assert.equal(paired.status(),200);
 const workspace=ctx.store.workspaces()[0];const ids:string[]=[];
 for(const title of ['今天要推进的项目','整理一周的阅读笔记','梳理产品功能与下一步计划','把手上的想法整理成清单','一段较长的会话标题，用来检查两行显示与省略，不影响右边的操作按钮','最近的灵感','准备下周的安排','检查文件与任务记录','周末计划','设计思路和反馈','新建一个小项目','随手记录的问题']){const r=await context.request.post(origin+'/api/sessions',{headers:{origin},data:{workspace_id:workspace.id,title}});assert.equal(r.status(),200);ids.push((await r.json()).id);}
 const owned=ids[0],other=ids[1];await page.addInitScript(id=>localStorage.setItem('pa.active',id),owned);
 await page.goto(origin);await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();await modelReady();
 assert.equal(await page.locator('.session-row').count(),ids.length);assert.equal(await page.locator('.session>svg,.session .brand-mark,.session-state-dot').count(),0);assert.equal(await page.locator('.session[aria-current=true]').count(),1);
 const ordinary=page.locator(`[data-session-id="${other}"]`);assert.equal(await ordinary.locator('.session-title').innerText(),'整理一周的阅读笔记');assert.equal(await ordinary.locator('.session-meta').innerText(),workspace.name);
 pass('ordinary sessions are text-only rows; title, workspace and semantic current selection are preserved');
 await page.mouse.move(1100,500);assert.equal(await ordinary.locator('.session-menu-trigger').evaluate(e=>getComputedStyle(e).opacity),'0');await ordinary.hover();assert.equal(await ordinary.locator('.session-menu-trigger').evaluate(e=>getComputedStyle(e).opacity),'1');
 await ordinary.locator('.session-menu-trigger').focus();await page.keyboard.press('Enter');await page.getByRole('menuitem',{name:'重命名',exact:true}).waitFor();await page.keyboard.press('Escape');assert.ok(await ordinary.locator('.session-menu-trigger').evaluate(e=>e===document.activeElement));assert.equal(await page.evaluate(()=>localStorage.getItem('pa.active')),owned);
 pass('desktop overflow actions appear on hover/focus; keyboard menu works without switching the selected session');
 await page.getByLabel('搜索会话',{exact:true}).fill('阅读笔记');assert.equal(await page.locator('.session-row').count(),1);await page.getByLabel('搜索会话',{exact:true}).fill('无此标题');await page.getByText('没有找到相关会话',{exact:true}).waitFor();await page.getByLabel('搜索会话',{exact:true}).fill('');assert.equal(await page.locator('.session-row').count(),ids.length);
 await ordinary.locator('.session-menu-trigger').click();await page.getByRole('menuitem',{name:'归档会话',exact:true}).click();await page.waitForFunction(id=>!document.querySelector(`[data-session-id="${id}"]`),other);assert.equal(ctx.store.session(other)?.archived,1);
 await page.getByRole('tab',{name:'已归档会话',exact:true}).click();await ordinary.waitFor();await ordinary.locator('.session-menu-trigger').click();await page.getByRole('menuitem',{name:'恢复会话',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.history-tabs button[aria-selected=true]')?.textContent?.includes('最近'));assert.equal(ctx.store.session(other)?.archived,0);
 await page.locator(`[data-session-id="${owned}"] .session`).click();await modelReady();
 pass('search, empty results, archive and restore keep their real behavior after the list refactor');
 for(const width of [320,390,430,768,1440]){
  await page.setViewportSize({width,height:width<701?844:950});await sidebar(true);await page.waitForTimeout(160);
  const dimensions=await page.evaluate(()=>{const sidebar=document.querySelector('.sidebar')!,list=document.querySelector('.session-list')!,title=document.querySelector('.session-title')!,button=document.querySelector('.session')!,utilities=document.querySelector('.sidebar-utilities')!;return {width:innerWidth,pageOverflow:document.documentElement.scrollWidth>innerWidth,listOverflow:list.scrollWidth>list.clientWidth,titleSize:getComputedStyle(title).fontSize,titleLeft:title.getBoundingClientRect().left-button.getBoundingClientRect().left,listHeight:list.getBoundingClientRect().height,sidebarWidth:sidebar.getBoundingClientRect().width,utilitiesHeight:utilities.getBoundingClientRect().height,menuOpacity:getComputedStyle(document.querySelector('.session-row:not(.is-active) .session-menu-trigger')!).opacity};});
  assert.equal(dimensions.pageOverflow,false);assert.equal(dimensions.listOverflow,false);assert.ok(dimensions.listHeight>470);assert.ok(dimensions.titleLeft>=10&&dimensions.titleLeft<=13);
  if(width<701){assert.equal(dimensions.titleSize,'15px');assert.equal(dimensions.menuOpacity,'1');}else assert.equal(dimensions.titleSize,'14px');
  report.metrics.push(dimensions);if([390,1440].includes(width))await page.screenshot({path:join(out,`sidebar-${width}.png`)});await sidebar(false);
 }
 pass('320–1440px layouts retain usable list space; mobile titles are 15px and touch actions remain visible');
 await page.setViewportSize({width:1440,height:950});
 for(const theme of ['jade','ocean','violet','sand','graphite']){await setTheme(page,theme);const samples=await palette(page);for(const sample of samples)assert.ok(sample.contrast>=4.5,JSON.stringify({theme,...sample}));report.metrics.push({theme,samples});assert.equal(await page.locator('.current-workspace').evaluate(e=>getComputedStyle(e).boxShadow),'none');assert.equal(await page.locator('.host-card').evaluate(e=>getComputedStyle(e).borderTopWidth),'0px');}
 await page.screenshot({path:join(out,'sidebar-graphite.png')});await setTheme(page,'jade');
 pass('all five skins preserve readable navigation text contrast; active/secondary states use neutral surfaces without stacked cards');
 const touch=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:2});await touch.addCookies(await context.cookies());await touch.addInitScript(id=>{(window as any).__name=(f:any)=>f;localStorage.setItem('pa.active',id);},owned);const phone=await touch.newPage();phone.on('pageerror',e=>errors.push(e.message));await phone.goto(origin);await phone.getByRole('button',{name:'打开会话列表',exact:true}).tap();await phone.waitForFunction(()=>Math.abs(document.querySelector('.sidebar')!.getBoundingClientRect().left)<.5);assert.ok(await phone.evaluate(()=>matchMedia('(pointer:coarse)').matches));assert.equal(await phone.locator('.session-row:not(.is-active) .session-menu-trigger').first().evaluate(e=>getComputedStyle(e).opacity),'1');await phone.locator('.session-row:not(.is-active) .session-menu-trigger').first().tap();await phone.getByRole('menuitem',{name:'重命名',exact:true}).waitFor();await phone.screenshot({path:join(out,'sidebar-touch-menu.png')});await touch.close();
 pass('touch emulation keeps row menus discoverable and tappable; no reliance on mouse hover');
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('先检查这段内容，等我补充。');await page.evaluate(()=>(window as any).__primaryButton=document.querySelector('.send-button'));await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();const rpc=instances.find(r=>r.path===ctx.store.session(owned)!.pi_path)!;
 assert.ok(await page.evaluate(()=>(window as any).__primaryButton===document.querySelector('.send-button')));assert.equal(await page.locator('.run-status button').count(),0);assert.equal(await page.locator('.composer button[data-action=stop]').count(),1);await page.locator(`[data-session-id="${owned}"] .session-activity`).filter({hasText:'执行中'}).waitFor();assert.equal(await page.locator('.session-state-dot').count(),1);
 pass('send becomes the single stop button at the same position; only the actual running session gets a small status marker');
 rpc.emit('event',{type:'extension_ui_request',id:'fixture-confirm',method:'confirm',title:'确认下一步',message:'这是受控测试。'});await page.locator(`[data-session-id="${owned}"] .session-activity`).filter({hasText:'待确认'}).waitFor();assert.equal(await page.locator(`[data-session-id="${owned}"] .session-activity`).evaluate(e=>e.classList.contains('attention')),true);await page.getByRole('button',{name:'确认',exact:true}).click();await page.locator('.interaction').waitFor({state:'detached'});
 pass('waiting-for-confirmation is labeled and distinguishable without relying on the dot color alone');
 await page.setViewportSize({width:390,height:844});await page.getByRole('textbox',{name:'消息',exact:true}).fill('请先总结，不改文件。');await page.getByLabel('发送方式',{exact:true}).selectOption('follow_up');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();assert.ok(rpc.queue.followUp.includes('请先总结，不改文件。'));assert.equal(rpc.calls.filter(c=>c.type==='abort').length,0);
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('另外关注界面的阅读层级。');await page.getByLabel('发送方式',{exact:true}).selectOption('steer');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();assert.ok(rpc.queue.steering.includes('另外关注界面的阅读层级。'));assert.equal(rpc.calls.filter(c=>c.type==='prompt').length,1);
 await page.screenshot({path:join(out,'running-composer-390.png')});
 pass('typing toggles stop to send; queued follow-up and steering both work without aborting or replaying the original task');
 await page.route('**/api/sessions/*/commands',async route=>{if(route.request().postDataJSON()?.type==='stop')await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'受控停止请求失败，请重试'})});else await route.continue();});await page.getByRole('button',{name:'停止',exact:true}).click();await page.locator('.toast').filter({hasText:'受控停止请求失败'}).waitFor();await page.getByRole('button',{name:'停止',exact:true}).waitFor();assert.equal(rpc.calls.filter(c=>c.type==='abort').length,0);await page.unroute('**/api/sessions/*/commands');
 pass('a rejected stop request unlocks the same button for manual retry without falsely showing the task as stopped');
 let stopRequests=0;const gate=new Promise<void>(resolve=>{releaseStop=resolve;});await page.route('**/api/sessions/*/commands',async route=>{if(route.request().postDataJSON()?.type==='stop'){stopRequests++;await gate;}await route.continue();});
 await page.getByRole('button',{name:'停止',exact:true}).evaluate((e:HTMLButtonElement)=>{e.click();e.click();});await page.getByRole('button',{name:'正在停止',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'正在停止',exact:true}).isDisabled(),true);await page.setViewportSize({width:1440,height:950});await page.getByRole('textbox',{name:'消息',exact:true}).fill('停止时写下的草稿应保留');await page.getByRole('textbox',{name:'消息',exact:true}).press('Enter');assert.equal(rpc.calls.filter(c=>c.type==='prompt').length,1);assert.equal(rpc.calls.filter(c=>c.type==='steer').length,1);await page.waitForTimeout(100);assert.equal(stopRequests,1);releaseStop();await page.locator('.run-finish').filter({hasText:'已停止'}).waitFor();await page.unroute('**/api/sessions/*/commands');assert.equal(rpc.calls.filter(c=>c.type==='abort').length,1);assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),'停止时写下的草稿应保留');await page.locator('.session-state-dot').waitFor({state:'detached'});assert.equal(await page.getByRole('button',{name:'发送消息',exact:true}).isDisabled(),false);
 pass('double-click stop dispatches once; Enter cannot submit during pending stop, and the unsent draft survives completion');
 await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();assert.equal(ctx.store.runs(owned).length,2);await page.getByRole('button',{name:'停止',exact:true}).click();await page.locator('.run-finish').filter({hasText:'已停止'}).waitFor();assert.equal(rpc.calls.filter(c=>c.type==='abort').length,2);assert.equal(await page.getByRole('button',{name:'发送消息',exact:true}).isDisabled(),true);
 pass('a subsequent run resets the stop latch; idle empty input returns to disabled send');
 assert.deepEqual(errors,[]);pass('zero browser JavaScript errors');report.state='passed';
}catch(e:any){report.state='failed';report.error=e.message;await page.screenshot({path:join(out,'failure.png')}).catch(()=>{});throw e;}
finally{releaseStop();report.errors=errors;writeFileSync(join(out,'acceptance.json'),JSON.stringify(report,null,2)+'\n');console.log('SIDEBAR_COMPOSER_ACCEPTANCE',JSON.stringify({state:report.state,checks:report.checks.length,error:report.error,engine:useWebKit?'webkit':'chrome'}));await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
