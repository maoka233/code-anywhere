// Layout regression for both engines. Only isolated HTTP/SDK stand-ins; no user tasks.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {chromium,webkit,type Page} from '@playwright/test';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';
import {FakeRpc} from '../tests/helpers.js';import {FakeChatDriver} from '../tests/claude-chat-helper.js';
const baseline=process.env.UI_BASELINE==='1',engine=process.env.UI_BROWSER==='webkit'?'webkit':'chromium';
const dir=mkdtempSync(join(tmpdir(),'pa-shared-ui-'));const native:FakeRpc[]=[];const chats:FakeChatDriver[]=[];
const longModel='fixture-model-with-an-intentionally-long-name-for-layout';
class Chat extends FakeChatDriver {constructor(ctx:any){super(ctx);this.ready=Promise.resolve({...ctx.serviceMetadata,commands:Array.from({length:48},(_,i)=>({name:'test-command-'+i+'-'.repeat(70),description:'工作区功能说明'.repeat(16)})),models:[{value:longModel,displayName:longModel,supportedEffortLevels:['low','high']}],mcp:[],skills:[],tools:[]});}}
const ctx=await createApp({dataDir:dir,port:4447,defaultProvider:'fixture',defaultModel:longModel},(_c,_cwd,path)=>{const d=new FakeRpc(path);d.model=longModel;native.push(d);return d;},v=>{const d=new Chat(v);chats.push(d);return d;});
await ctx.app.listen({port:4447,host:'127.0.0.1'});const origin='http://127.0.0.1:4447';
const pair=newPairCode(ctx.store,ctx.config);const paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'isolated UI test'}});const cookie=paired.cookies[0];const headers={cookie:cookie.name+'='+cookie.value,origin};
const ws=ctx.store.workspaces()[0];
const pi=(await ctx.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id:ws.id,title:'当前工作区 · 长输出验收'}})).json();
const pr=await ctx.manager.ensure(pi.id);const pd=native[0];
const text='这是一段用于验证滚动和输入区布局的隔离内容。'.repeat(8)+'\n\n```ts\n'+('const veryLongValue = "'+'x'.repeat(300)+'";\n').repeat(12)+'```';
pd.messages=Array.from({length:36},(_,i)=>({role:i%2?'assistant':'user',content:[{type:'text',text:i%2?text:'测试请求 '+i}],timestamp:Date.now()+i,stopReason:'stop'}));pd.persist();pr.projection.messages=pd.messages;
const other=join(dir,'other');mkdirSync(other);const otherWs=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',otherWs,'其他工作区',other,Date.now());
await ctx.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id:otherWs,title:'不应出现在当前工作区的会话'}});
const profile=ctx.claudeChats.connections.save({name:'fixture',baseUrl:'https://fixture.invalid',apiKey:'dummy-layout-key',model:longModel});
const cc=ctx.claudeChats.create({id:randomUUID(),workspace_id:ws.id,profile_id:profile.id,title:pi.title});
for(let i=0;i<36;i++)ctx.store.exec('INSERT INTO claude_chat_messages VALUES(?,?,?,?,?)','ui-'+i,cc.id,'fixture',Date.now()+i,JSON.stringify({id:'ui-'+i,runId:'fixture',role:i%2?'assistant':'user',at:Date.now()+i,blocks:[{type:'text',text:i%2?text:'测试请求 '+i}]}));
ctx.claudeChats.create({id:randomUUID(),workspace_id:otherWs,profile_id:profile.id,title:'不应出现在当前工作区的会话'});
const browser=await(engine==='webkit'?webkit:chromium).launch(engine==='chromium'?{channel:process.platform==='darwin'?'chrome':undefined,headless:true}:{headless:true});
const context=await browser.newContext({viewport:{width:1180,height:700},serviceWorkers:'block'});await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);
// tsx preserves local function names inside serialized page callbacks.
await context.addInitScript('globalThis.__name = (value) => value;');
await context.addInitScript(({pi,cc})=>{localStorage.setItem('pa.active',pi);localStorage.setItem('pa.chat.active',cc);}, {pi:pi.id,cc:cc.id});
const page=await context.newPage(),errors:string[]=[],checks:string[]=[],measurements:any[]=[];page.on('pageerror',e=>errors.push(e.message));
const evidence=process.env.UI_EVIDENCE||join(ctx.config.root,'docs/evidence/shared-ui-20260926',engine);mkdirSync(evidence,{recursive:true});
function check(ok:boolean,label:string){if(!ok)console.log('LAYOUT_FAILURE_MEASUREMENT',JSON.stringify(measurements.at(-1)));if(!baseline)assert.ok(ok,label);checks.push((ok?'PASS ':'FAIL ')+label);console.log((ok?'PASS ':'FAIL ')+label);}
async function geometry(page:Page,mode:'pi'|'claude'){
 return page.evaluate(mode=>{const get=(s:string)=>{const el=document.querySelector<HTMLElement>(s)!;if(!el)return null;const r=el.getBoundingClientRect(),c=getComputedStyle(el);return {x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom,right:r.right,scrollW:el.scrollWidth,clientW:el.clientWidth,scrollH:el.scrollHeight,clientH:el.clientHeight,bg:c.backgroundColor,font:c.fontSize,overflowX:c.overflowX};};
 const selectors=mode==='pi'?'.conversation-model-picker .inline-selector':'.cc-selectors .inline-selector,.cc-selectors>select';
 return {viewport:{w:innerWidth,h:innerHeight,visualHeight:visualViewport?.height,visualTop:visualViewport?.offsetTop,scale:visualViewport?.scale,appliedHeight:document.documentElement.style.getPropertyValue('--viewport-height'),appliedTop:document.documentElement.style.getPropertyValue('--viewport-offset-top')},document:{w:document.documentElement.scrollWidth,h:document.documentElement.scrollHeight},main:get(mode==='pi'?'.main':'.cc-main'),scroll:get(mode==='pi'?'.scroll-area':'.cc-scroll'),composer:get(mode==='pi'?'.composer-wrap':'.cc-composer-wrap'),input:get(mode==='pi'?'textarea[aria-label="消息"]':'textarea[aria-label="发送给 Claude 的消息"]'),sidebar:get(mode==='pi'?'.sidebar':'.app-sidebar,.cc-sidebar'),fields:[...document.querySelectorAll<HTMLElement>(selectors)].map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})};},mode);
}
try{
 const sidebarMetrics:any[]=[];
 for(const mode of ['pi','claude'] as const){
  await page.setViewportSize({width:1180,height:700});await page.goto(origin+(mode==='pi'?'/':'/claude'));await page.getByLabel(mode==='pi'?'消息':'发送给 Claude 的消息',{exact:true}).waitFor();await page.waitForTimeout(700);
  const gm=await geometry(page,mode);sidebarMetrics.push(gm.sidebar);check(await page.locator('.app-sidebar').count()===1,mode+' uses shared sidebar component');
  check(await page.locator('.sidebar .session-row,.cc-session-list>button').filter({hasText:'不应出现在当前工作区'}).count()===0,mode+' sidebar scopes sessions to current workspace');
  await page.screenshot({path:join(evidence,mode+'-desktop.png')});
  for(const size of [{width:1180,height:500},{width:820,height:420},{width:390,height:844},{width:320,height:568},{width:390,height:360},{width:844,height:390}]){
   await page.setViewportSize(size);await page.waitForTimeout(240);
   const input=page.getByLabel(mode==='pi'?'消息':'发送给 Claude 的消息',{exact:true});await input.fill('中文输入，正文不能挤走输入框。\n'.repeat(18));await page.waitForTimeout(180);
   const g=await geometry(page,mode);measurements.push({mode,...g});
   check(!!g.composer&&g.composer.y>=0&&g.composer.b<=size.height+1,`${mode} composer stays visible at ${size.width}x${size.height}`);
   check(g.document.w<=size.width+1&&g.document.h<=size.height+1,`${mode} page cannot scroll sideways/under composer at ${size.width}x${size.height}`);
   check(!!g.scroll&&g.scroll.h>=48&&g.scroll.b<=g.composer!.y+1,`${mode} long output scrolls inside its own bounded region ${size.width}x${size.height}`);
   const widths=g.fields.map(f=>f.w);check(widths.length>=3&&Math.max(...widths)-Math.min(...widths)<2,`${mode} selector columns have equal widths at ${size.width}x${size.height}`);
   if(size.width===390&&size.height===360)await page.screenshot({path:join(evidence,mode+'-keyboard-sized.png')});await input.fill('');
  }
 }
 check(sidebarMetrics.every(Boolean)&&Math.abs(sidebarMetrics[0].w-sidebarMetrics[1].w)<1&&sidebarMetrics[0].bg===sidebarMetrics[1].bg,'Pi and Claude share sidebar width and background');
 await page.setViewportSize({width:390,height:700});await page.getByRole('button',{name:'打开 Claude 命令面板',exact:true}).click();await page.getByRole('dialog').waitFor();await page.waitForTimeout(250);
 const dialog=page.getByRole('dialog'),list=page.locator('.cc-command-list');
 const before=await dialog.boundingBox();await list.evaluate(e=>{e.scrollLeft=999;e.scrollTop=e.scrollHeight;});await page.waitForTimeout(150);const after=await dialog.boundingBox();
 const d=await dialog.evaluate(e=>({w:e.clientWidth,sw:e.scrollWidth,left:e.scrollLeft,top:e.scrollTop})),l=await list.evaluate(e=>({w:e.clientWidth,sw:e.scrollWidth,left:e.scrollLeft,top:e.scrollTop}));
 check(d.sw<=d.w+1&&l.sw<=l.w+1&&d.left===0&&l.left===0,'mobile command dialog and command list have no horizontal scroll range');
 check(!!before&&!!after&&Math.abs(before.x-after.x)<1&&l.top>0,'vertical command scrolling keeps dialog anchored');
 check(await page.getByRole('button',{name:'关闭',exact:true}).isVisible(),'command sheet close stays reachable');
 const rowsFit=await list.evaluate(e=>[...e.children].every((node,i,all)=>{const row=node.getBoundingClientRect(),next=all[i+1]?.getBoundingClientRect(),span=node.querySelector('span')?.getBoundingClientRect();return (!next||row.bottom<=next.top+1)&&(!span||span.bottom<=row.bottom+1);}));
 check(rowsFit,'long command descriptions never overlap the next command row');
 await page.screenshot({path:join(evidence,'commands-mobile.png')});await page.getByRole('button',{name:'关闭',exact:true}).click();
 check(errors.length===0,'no browser JavaScript errors');check(native.every(d=>!d.calls.some(c=>c.type==='prompt'))&&chats.every(d=>!d.calls.some(c=>c.message)),'layout checks never dispatch model tasks');
 writeFileSync(join(evidence,baseline?'baseline.json':'report.json'),JSON.stringify({engine,baseline,checks,measurements,errors,scope:'Isolated authenticated HTTP, fake native drivers, long real DOM messages, viewport/keyboard-size emulation; not physical iPhone'},null,2)+'\n');
}finally{await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
