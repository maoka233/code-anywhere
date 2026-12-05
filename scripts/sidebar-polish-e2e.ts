/** Isolated UI/HTTP/FakeRpc verification. No production conversations or model calls. */
import assert from 'node:assert/strict';
import {chromium,webkit} from '@playwright/test';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server/app.js';
import {FakeRpc,until} from '../tests/helpers.js';
import {newPairCode} from '../server/auth.js';
const reserve=createServer();await new Promise<void>(r=>reserve.listen(0,'127.0.0.1',r));const port=(reserve.address() as any).port;await new Promise<void>(r=>reserve.close(()=>r()));
const dir=mkdtempSync(join(tmpdir(),'pa-sidebar-polish-')),instances:FakeRpc[]=[];
const ctx=await createApp({dataDir:dir,port,defaultProvider:'fixture',defaultModel:'fixture-model'},(_c,_cwd,path)=>{const rpc=new FakeRpc(path);instances.push(rpc);return rpc;});
const workspace=ctx.store.workspaces()[0],owned=randomUUID(),other=randomUUID(),now=Date.now();
const titles=['整理项目进展，把接下来的几件事安排清楚','一周灵感与行动清单','继续昨天的讨论','检查文件改动和测试结果','Weekend notes and ideas','把长文档里的重点整理出来','今天要处理的事情','研究记录与后续计划','产品上线前的准备','完善移动端阅读体验','旅行安排','第二个项目的工作记录','随手记下一个新想法','较长的会话名称：检查文本换行和完整标题能否被读出'];
for(let i=0;i<titles.length;i++){const id=i===0?owned:i===1?other:randomUUID();ctx.store.exec('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?)',id,workspace.id,titles[i],join(dir,'sessions',id+'.jsonl'),'fixture','fixture-model','off',0,now-i,now-i);}
const rpc=(await ctx.manager.ensure(owned)).rpc as FakeRpc;
rpc.message({role:'user',content:'把最近的进展和下一步整理一下。',timestamp:now});
rpc.message({role:'assistant',content:[{type:'text',text:'## 接着把事情做好\n\n先把最重要的内容放在前面，让阅读和查找都更直接。\n\n下一步继续完善项目，记录关键决定，并检查实际结果。'}],stopReason:'stop',timestamp:now+1});
await ctx.app.listen({host:'127.0.0.1',port});
const isWebKit=process.env.PI_UI_BROWSER==='webkit',browser=isWebKit?await webkit.launch({headless:true}):await chromium.launch({channel:'chrome',headless:true});
// Controlled delayed-stop injection must bypass service-worker forwarding.
const context=await browser.newContext({viewport:{width:1440,height:950},serviceWorkers:'block'}),page=await context.newPage();
await page.addInitScript('window.__name=(f)=>f;');
const out=join(ctx.config.root,'docs/evidence/sidebar-polish-20260923/controls-regression',isWebKit?'webkit':'chrome');mkdirSync(out,{recursive:true});
const checks:string[]=[],errors:string[]=[],metrics:any[]=[],contrast:any[]=[];page.on('pageerror',e=>errors.push(e.message));
const pass=(name:string)=>{checks.push(name);console.log('PASS',name);};
const report:any={engine:isWebKit?'desktop WebKit':'Chrome',scope:'Isolated HTTP and FakeRpc fixture; viewport and pointer emulation, not physical iPhone.',checks,metrics,contrast};
let release=()=>{};
async function openNav(){if(await page.getByRole('button',{name:'打开会话列表',exact:true}).isVisible()&&!await page.locator('.sidebar-backdrop').count())await page.getByRole('button',{name:'打开会话列表',exact:true}).click();await page.waitForFunction(()=>{const s=document.querySelector('.sidebar')!.getBoundingClientRect();return s.left>=-.5});}
async function closeNav(){if(await page.locator('.sidebar-backdrop').count())await page.locator('.sidebar').getByRole('button',{name:'关闭会话列表',exact:true}).click();}
try{
 await page.goto(`http://127.0.0.1:${port}`);const pair=newPairCode(ctx.store,ctx.config);await page.getByLabel('输入 Mac 上的配对码').fill(pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();await page.waitForFunction(()=>!document.querySelector('select[aria-label="模型"]')?.hasAttribute('disabled'));
 assert.equal(await page.locator('.session').count(),titles.length);assert.equal(await page.locator('.session>svg,.session-state-dot').count(),0);assert.equal(await page.locator('.session[aria-current="true"]').count(),1);assert.equal(await page.locator('.sidebar-foot').count(),0);pass('text-only conversation rows preserve titles/workspaces/menus and mark the current selection semantically');
 await page.getByLabel('搜索会话',{exact:true}).fill('Weekend');assert.equal(await page.locator('.session').count(),1);assert.match(await page.locator('.session').innerText(),/Weekend notes/);await page.getByLabel('搜索会话',{exact:true}).fill('未匹配的内容');await page.getByText('没有找到相关会话',{exact:true}).waitFor();await page.getByLabel('搜索会话',{exact:true}).fill('');pass('search and empty state remain usable without decorative icons');
 await page.locator('.session-row.is-active>.session-menu-trigger').focus();await page.keyboard.press('Enter');await page.getByRole('menuitem',{name:'重命名',exact:true}).waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('.session-row.is-active>.session-menu-trigger').evaluate(el=>el===document.activeElement),true);pass('keyboard access to the quiet action menu and Escape focus restoration are preserved');
 const otherRow=page.locator(`[data-session-id="${other}"]`);await otherRow.hover();await otherRow.locator('.session-menu-trigger').click();await page.getByRole('menuitem',{name:'归档会话',exact:true}).click();await page.getByRole('tab',{name:'已归档会话',exact:true}).click();await page.locator(`[data-session-id="${other}"]`).waitFor();await page.locator(`[data-session-id="${other}"] .session-menu-trigger`).click();await page.getByRole('menuitem',{name:'恢复会话',exact:true}).click();await page.locator(`[data-session-id="${owned}"] .session`).click();await page.getByText('接着把事情做好',{exact:true}).waitFor();pass('archive and restore still work from the row menu without deleting history');
 for(const theme of ['jade','ocean','violet','sand','graphite']){
  await page.evaluate(value=>{localStorage.setItem('pa.appearance',value);window.dispatchEvent(new StorageEvent('storage',{key:'pa.appearance',newValue:value}));},theme);
  // Force style resolution, then measure settled surfaces rather than a
  // temporary transparent-to-filled selection or theme transition.
  await page.evaluate(()=>getComputedStyle(document.querySelector('.session-row.is-active')!).backgroundColor);
  await page.waitForTimeout(220);
  const measured=await page.evaluate(()=>{
   const sidebar=document.querySelector('.sidebar')!,row=document.querySelector('.session-row.is-active')!,meta=row.querySelector('.session-meta')!,search=document.querySelector('.search')!;
   const cv=document.createElement('canvas');cv.width=cv.height=1;const cx=cv.getContext('2d')!;
   const rgb=(color:string)=>{cx.clearRect(0,0,1,1);cx.fillStyle=color;cx.fillRect(0,0,1,1);return [...cx.getImageData(0,0,1,1).data].slice(0,3).map(x=>x/255)};
   const lum=(color:string)=>rgb(color).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
   const ratio=(a:string,b:string)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
   const title=getComputedStyle(row.querySelector('.session-title')!),secondary=getComputedStyle(meta).color,activeBg=getComputedStyle(row).backgroundColor,bg=getComputedStyle(sidebar).backgroundColor;
   return {theme:document.documentElement.dataset.theme,titleColor:title.color,activeBg,sidebarBg:bg,activeImage:getComputedStyle(row).backgroundImage,navActive:getComputedStyle(row).getPropertyValue('--nav-active'),title:ratio(title.color,activeBg),secondary:ratio(secondary,bg),secondaryActive:ratio(secondary,activeBg),placeholder:ratio(getComputedStyle(search.querySelector('input')!,'::placeholder').color,getComputedStyle(search).backgroundColor),activeBorder:getComputedStyle(row).borderTopWidth,activeShadow:getComputedStyle(row).boxShadow,titleWeight:title.fontWeight};
  });
  assert.ok(measured.title>=7,JSON.stringify(measured));assert.ok(measured.secondary>=4.5,JSON.stringify(measured));assert.ok(measured.secondaryActive>=4.5,JSON.stringify(measured));assert.ok(measured.placeholder>=4.5,JSON.stringify(measured));assert.equal(measured.activeBorder,'0px');assert.equal(measured.activeShadow,'none');contrast.push(measured);
 }
 pass('five themes have measured readable navigation text/placeholder contrast and borderless, shadow-free active rows');
 for(const width of [320,375,390,430,768,1440]){
  await page.setViewportSize({width,height:width<701?844:950});await openNav();
  const m=await page.evaluate(()=>{const side=document.querySelector('.sidebar')!,list=document.querySelector('.session-list')!,row=document.querySelector('.session-row.is-active')!,text=row.querySelector('.session-title')!,r=text.getBoundingClientRect();return {width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,listHeight:list.getBoundingClientRect().height,textWidth:r.width,titleFont:getComputedStyle(text).fontSize,secondaryFont:getComputedStyle(row.querySelector('.session-meta')!).fontSize,settingsBottom:document.querySelector('.host-card')!.getBoundingClientRect().bottom,sidebarBottom:side.getBoundingClientRect().bottom};});
  assert.equal(m.overflow,false);assert.ok(m.listHeight>480,JSON.stringify(m));assert.ok(m.settingsBottom<=m.sidebarBottom+.5);assert.equal(m.titleFont,width<701?'15px':'14px');metrics.push(m);
  if(width===390||width===1440){for(const theme of ['jade','graphite']){await page.evaluate(value=>{localStorage.setItem('pa.appearance',value);window.dispatchEvent(new StorageEvent('storage',{key:'pa.appearance',newValue:value}));},theme);await page.screenshot({path:join(out,`sidebar-${theme}-${width}.png`)});}}
  await closeNav();
 }
 pass('320–1440px layouts retain over 480px for sessions, larger readable titles and visible footer controls');
 await page.setViewportSize({width:390,height:844});await openNav();await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await page.locator('.sidebar').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');await closeNav();pass('reduced-motion mode disables sidebar movement without hiding controls');
 await page.setViewportSize({width:1440,height:950});await page.emulateMedia({reducedMotion:'no-preference'});await page.evaluate(()=>{localStorage.setItem('pa.appearance','jade');window.dispatchEvent(new StorageEvent('storage',{key:'pa.appearance',newValue:'jade'}));});
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('继续处理（受控界面测试）');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();
 assert.equal(await page.locator('.run-status button,.stop-text').count(),0);assert.equal(await page.locator('.composer-bar .send-button[data-action="stop"]').count(),1);assert.equal(await page.locator('.send-button').getAttribute('type'),'button');await page.locator('.session-row.is-active .session-activity').filter({hasText:'执行中'}).waitFor();pass('active task gets one labeled state point and the primary send button becomes stop in place');
 const currentRun=ctx.store.runs(owned)[0];ctx.store.exec('UPDATE runs SET state=? WHERE id=?','waiting_for_user',currentRun.id);ctx.events.publish(owned,currentRun.id,'run',{...currentRun,state:'waiting_for_user'},true);await page.locator('.session-row.is-active .session-activity.attention').filter({hasText:'待确认'}).waitFor();assert.equal(await page.locator('.session-state-dot').count(),1);ctx.store.exec('UPDATE runs SET state=? WHERE id=?','running',currentRun.id);ctx.events.publish(owned,currentRun.id,'run',{...currentRun,state:'running'},true);pass('waiting for confirmation changes only the real task marker, with visible text rather than color alone');
 await page.setViewportSize({width:390,height:844});await page.getByRole('textbox',{name:'消息',exact:true}).fill('补充一个要求');await page.getByLabel('发送方式',{exact:true}).selectOption('follow_up');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();assert.equal(rpc.calls.filter(c=>c.type==='follow_up').length,1);assert.equal(rpc.calls.filter(c=>c.type==='prompt').length,1);pass('typing a follow-up restores the arrow, dispatches exactly once, then returns to stop');
 await page.screenshot({path:join(out,'running-stop-390.png')});
 for(const width of [320,390]){await page.setViewportSize({width,height:440});const r=await page.locator('.send-button').boundingBox();assert.ok(r&&r.x>=0&&r.x+r.width<=width&&r.y+r.height<=440);assert.equal(await page.locator('.composer-route-fields select').count(),3);}pass('stop and all three direct selectors stay on screen at reduced keyboard height');
 await page.setViewportSize({width:1440,height:950});
 let stops=0;const gate=new Promise<void>(resolve=>{release=resolve;});await page.route('**/api/sessions/*/commands',async route=>{if(route.request().postDataJSON()?.type==='stop'){stops++;await gate;}await route.continue();});
 await page.getByRole('button',{name:'停止',exact:true}).click();await page.getByRole('button',{name:'正在停止',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'正在停止',exact:true}).isDisabled(),true);
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('停止期间保留的草稿');await page.getByRole('textbox',{name:'消息',exact:true}).press('Enter');await page.locator('.send-button').evaluate(el=>(el as HTMLButtonElement).click());await page.waitForTimeout(150);assert.equal(stops,1);assert.equal(rpc.calls.filter(c=>c.type==='prompt').length,1);assert.equal(rpc.calls.filter(c=>c.type==='follow_up').length,1);release();await page.locator('.run-finish').filter({hasText:'已停止'}).waitFor();await page.getByRole('button',{name:'发送消息',exact:true}).waitFor();assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),'停止期间保留的草稿');await page.waitForFunction(()=>!document.querySelector('.session-state-dot'));pass('pending stop is single-dispatch, blocks Enter/double-click submissions and preserves unsent text after cancellation');
 await page.reload();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),'停止期间保留的草稿');assert.equal(rpc.calls.filter(c=>c.type==='prompt').length,1);assert.equal(await page.locator('.session-state-dot').count(),0);pass('refresh retains the cancelled history and draft without replay or stale running dots');
 assert.deepEqual(errors,[]);pass('no browser JavaScript errors');report.state='passed';
}catch(e:any){report.state='failed';report.error=e.message;await page.screenshot({path:join(out,'failure.png')}).catch(()=>{});throw e;}
finally{release();await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});writeFileSync(join(out,'acceptance.json'),JSON.stringify(report,null,2)+'\n');console.log('SIDEBAR_POLISH',JSON.stringify({state:report.state,checks:checks.length,error:report.error,metrics,contrast}));}
