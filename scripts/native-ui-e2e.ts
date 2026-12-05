/** Isolated HTTP + RPC event fixture. Never touches production conversations,
 * provider credentials or docs/mock. Viewports are emulation, not an iPhone. */
import assert from 'node:assert/strict';
import {chromium,webkit} from '@playwright/test';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server/app.js';
import {FakeRpc,until} from '../tests/helpers.js';
import {newPairCode} from '../server/auth.js';
import {visionFixture} from './vision-fixture.js';

const reserve=createServer();await new Promise<void>(r=>reserve.listen(0,'127.0.0.1',r));const port=(reserve.address() as any).port;await new Promise<void>(r=>reserve.close(()=>r()));
const dir=mkdtempSync(join(tmpdir(),'pa-native-ui-')),instances:FakeRpc[]=[];
const choices=[{provider:'fixture',id:'fixture-model',name:'Example Model · Long Model Name',reasoning:true,input:['text','image']},{provider:'fixture',id:'other-model',name:'Other Model',reasoning:true,input:['text','image']},{provider:'secondary',id:'fixture-model',name:'Secondary Model',reasoning:true,input:['text','image']}];
const ctx=await createApp({dataDir:dir,port,defaultProvider:'fixture',defaultModel:'fixture-model'},(_c,_cwd,path)=>{
 const rpc=new FakeRpc(path),original=rpc.request.bind(rpc);instances.push(rpc);rpc.request=async(type,args)=>type==='get_available_models'?{models:choices}:original(type,args);return rpc;
});
await ctx.app.listen({host:'127.0.0.1',port});
const useWebKit=process.env.PI_UI_BROWSER==='webkit';
const browser=useWebKit?await webkit.launch({headless:true}):await chromium.launch({channel:process.platform==='darwin'?'chrome':undefined,headless:true});
const context=await browser.newContext({viewport:{width:1440,height:950}}),page=await context.newPage();
await page.addInitScript('window.__name=(f)=>f;Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.__copiedCode=text;}}});');
const out=join(ctx.config.root,'docs/evidence/typography-inline-20260923'+(useWebKit?'/webkit':''));mkdirSync(out,{recursive:true});
const errors:string[]=[],checks:string[]=[],metrics:any[]=[];page.on('pageerror',e=>errors.push(e.message));
const pass=(label:string)=>{checks.push(label);console.log('PASS',label);};
let owned='',rpc:FakeRpc|undefined;
async function previewSurvivesStatus(){
 const dialog=page.getByRole('dialog');await dialog.evaluate(el=>{(window as any).__heldPreview=el;});
 rpc!.emit('event',{type:'queue_update',steering:[],followUp:[]});ctx.events.flush();await page.waitForTimeout(350);
 assert.equal(await dialog.evaluate(el=>(window as any).__heldPreview===el),true,'Status updates must not remount or close an open preview');
}
try{
 await page.goto(`http://127.0.0.1:${port}`);const pair=newPairCode(ctx.store,ctx.config);await page.getByLabel('输入 Mac 上的配对码').fill(pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();
 await page.waitForFunction(()=>document.querySelector('.model-picker-trigger')?.textContent?.includes('fixture-model'));
 owned=(await page.evaluate(()=>localStorage.getItem('pa.active')))!;
 await page.evaluate(async()=>{const ws=await(await fetch('/api/workspaces')).json();for(const title of ['新产品上线前，需要整理的几件事','把一周的灵感整理成行动清单','旅行安排与日程准备','改进项目首页的阅读体验','整理这份长文档里的重点','研究记录与后续计划','检查代码改动与测试结果','项目进展与团队协作','周末待办与生活安排','近期阅读笔记','新的探索与想法','上次讨论的后续工作']){const r=await fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:ws[0].id,title})});if(!r.ok)throw Error('Fixture session creation failed');}});
 pass('pairing and session bootstrap use the real HTTP interface');
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('保留这段尚未发送的草稿');
 assert.equal(await page.locator('.model-settings-sheet').count(),0);assert.equal(await page.getByLabel('上游',{exact:true}).isVisible(),true);await page.getByLabel('上游',{exact:true}).selectOption('secondary');
 await page.waitForFunction(()=>!document.querySelector('select[aria-label="上游"]')?.hasAttribute('disabled'));
 assert.equal(await page.getByLabel('模型',{exact:true}).inputValue(),'fixture-model');await page.getByLabel('推理强度',{exact:true}).selectOption('high');await page.waitForFunction(()=>!document.querySelector('select[aria-label="推理强度"]')?.hasAttribute('disabled'));
 assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),'保留这段尚未发送的草稿');assert.equal(ctx.store.session(owned)?.provider,'secondary');assert.equal(ctx.store.session(owned)?.thinking,'high');pass('direct native provider/model/thinking selectors work without a settings dialog and preserve the unsent draft');
 const image=visionFixture();writeFileSync(join(ctx.store.workspaces()[0].path,'output image.png'),image);
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('帮我整理项目进展，并把结果放在这里。');await page.getByRole('button',{name:'发送消息',exact:true}).click();await until(()=>ctx.store.runs(owned).length===1);rpc=instances.find(r=>r.path===ctx.store.session(owned)!.pi_path)!;
 await page.locator('.user-message').filter({hasText:'帮我整理项目进展，并把结果放在这里。'}).waitFor();
 const timestamp=Date.now();
 for(let i=0;i<12;i++){
  rpc.message({role:'assistant',timestamp:timestamp+i*3,content:[{type:'thinking',thinking:'DETAIL_THINK_'+i},{type:'text',text:'检查第 '+(i+1)+' 项',phase:'commentary'},{type:'toolCall',id:'call-'+i,name:'read',arguments:{path:'notes/section-'+i+'.md'}}]});
  rpc.emit('event',{type:'tool_execution_start',toolCallId:'call-'+i,toolName:'read',args:{path:'notes/section-'+i+'.md'}});
  const content:any[]=[{type:'text',text:('OUTPUT_'+i+' ').repeat(600)}];if(i===11)content.push({type:'image',mimeType:'image/png',data:image.toString('base64')});
  rpc.message({role:'toolResult',toolCallId:'call-'+i,toolName:'read',timestamp:timestamp+i*3+1,content});rpc.emit('event',{type:'tool_execution_end',toolCallId:'call-'+i,result:{content},isError:false});
 }
 await page.locator('.tool-activity').waitFor();await page.waitForFunction(()=>document.querySelector('.activity-summary-meta')?.textContent?.includes('12 次调用'));
 assert.equal(await page.locator('.tool-activity').count(),1);assert.equal(await page.locator('.tool-activity').evaluate(el=>(el as HTMLDetailsElement).open),false);assert.equal(await page.locator('.tool-activity pre').count(),0);assert.equal(await page.locator('.tool-result').count(),0);pass('12 sequential tool calls collapse into one live status; raw logs are not mounted while closed');
 await page.locator('.tool-activity>summary').click();await page.locator('.activity-tool').first().locator('summary').click();await page.locator('.activity-tool-detail pre').filter({hasText:'OUTPUT_0'}).waitFor();
 rpc.emit('event',{type:'tool_execution_update',toolCallId:'call-11',partialResult:{content:[{type:'text',text:'LATE_OUTPUT_FIXTURE'}]}});await page.waitForTimeout(150);assert.equal(await page.locator('.tool-activity').evaluate(el=>(el as HTMLDetailsElement).open),true);pass('explicit expansion reveals parameters and original output, and stays expanded during updates');
 await page.locator('.activity-tool').last().locator('summary').click();const nativeToolImage=page.locator('.activity-tool').last().locator('img');await nativeToolImage.waitFor();await page.waitForFunction(()=>Array.from(document.querySelectorAll('.activity-tool img')).some(i=>(i as HTMLImageElement).naturalWidth>0));pass('native tool-result image bytes are retrievable on demand, not discarded');
 await page.locator('.tool-activity>summary').click();
 for(const width of [320,390]){await page.setViewportSize({width,height:844});await page.waitForTimeout(120);const rects=await page.locator('.composer-bar').evaluate(el=>Array.from(el.children).filter(x=>getComputedStyle(x).display!=='none').map(x=>x.getBoundingClientRect().toJSON()));assert.ok(rects.every(r=>r.left>=0&&r.right<=width));assert.ok(Math.max(...rects.map(r=>r.y+r.height/2))-Math.min(...rects.map(r=>r.y+r.height/2))<8);}
 assert.equal(await page.getByLabel('上游',{exact:true}).isDisabled(),true);assert.equal(await page.getByLabel('模型',{exact:true}).isDisabled(),true);assert.equal(await page.getByLabel('推理强度',{exact:true}).isDisabled(),true);
 await page.getByLabel('发送方式',{exact:true}).selectOption('follow_up');assert.equal(await page.getByLabel('发送方式',{exact:true}).inputValue(),'follow_up');await page.getByLabel('发送方式',{exact:true}).selectOption('steer');
 pass('running mobile toolbar stays one row at 320px/390px; routes lock during execution and send mode remains available beside status');
 rpc.message({role:'assistant',timestamp:timestamp+50,stopReason:'stop',content:[{type:'text',phase:'final_answer',text:'## 项目进展已整理\n\n我们先把最重要的事情放在前面：让内容更容易阅读，让下一步动作一眼就能找到。\n\n### 接下来可以推进的工作\n\n页面结构已经梳理清楚，交互入口也保留完整。执行过程收在上面的记录里，需要时可以展开。\n\n```ts\nconst nextStep = { focus: "阅读与交互", ready: true };\n```\n\n![示例输出图片](<output image.png>)\n\n[打开这张图片](<output image.png>)\n\n这是一张仅用于回归验收的图片，不来自任何用户的聊天或设计截图。'}]});
 rpc.message({role:'assistant',timestamp:timestamp+51,stopReason:'stop',content:[{type:'image',mimeType:'image/png',data:image.toString('base64')}]});
 rpc.emit('event',{type:'agent_end',messages:[],willRetry:false});rpc.emit('event',{type:'agent_settled'});
 await page.locator('.run-finish').filter({hasText:'已完成'}).waitFor();
 await page.waitForFunction(()=>{const images=Array.from(document.querySelectorAll('.output-image-button>img')) as HTMLImageElement[];return images.length>=2&&images.every(i=>i.naturalWidth>0);});
 pass('workspace-relative Markdown image and image-only native assistant reply both load');
 assert.equal(await page.locator('.assistant-label,.assistant-message .pi-mark,.assistant-message .brand-mark').count(),0);pass('assistant replies have no repeated avatar, logo or Pi heading');
 await page.getByRole('button',{name:'复制代码',exact:true}).click();assert.equal(await page.evaluate(()=>(window as any).__copiedCode),'const nextStep = { focus: "阅读与交互", ready: true };\n');
 await page.getByRole('button',{name:'展开代码',exact:true}).click();await page.getByRole('dialog',{name:'代码 · TypeScript',exact:true}).waitFor();assert.match(await page.getByLabel('完整代码内容',{exact:true}).innerText(),/nextStep/);await previewSurvivesStatus();await page.getByRole('button',{name:'关闭',exact:true}).click();
 pass('code frame has a language header, exact code copying and a scrollable full-screen viewer');
 await page.getByRole('button',{name:'查看图片 示例输出图片',exact:true}).click();await page.getByRole('dialog',{name:'示例输出图片',exact:true}).waitFor();await page.waitForFunction(()=>!!(document.querySelector('.image-full-preview') as HTMLImageElement)?.naturalWidth);await page.getByRole('button',{name:'查看细节',exact:true}).click();assert.equal(await page.locator('.image-viewer-stage.zoomed').count(),1);await page.getByRole('button',{name:'适合屏幕',exact:true}).click();await page.getByRole('button',{name:'关闭',exact:true}).click();pass('image viewer opens full-size, supports zoom and closes back into the exact conversation');
 await page.getByRole('link',{name:'打开这张图片',exact:true}).click();await page.getByRole('dialog').waitFor();await previewSurvivesStatus();await page.getByRole('button',{name:'关闭',exact:true}).click();pass('ordinary image links also open a preview instead of a broken web-relative page');
 const promptCount=instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='prompt').length,0);
 await page.reload();await page.locator('.run-finish').waitFor();await page.waitForFunction(()=>Array.from(document.querySelectorAll('.output-image-button>img')).every(i=>(i as HTMLImageElement).naturalWidth>0));assert.equal(instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='prompt').length,0),promptCount);assert.equal(await page.locator('.tool-activity').evaluate(el=>(el as HTMLDetailsElement).open),false);pass('refresh restores output images and collapsed history without replaying the task');
 for(const width of [320,375,390,430,768,1024,1440,1920]){
  await page.setViewportSize({width,height:width<701?844:950});await page.waitForTimeout(160);
  const m=await page.evaluate(()=>{const bounds=(s:string)=>document.querySelector(s)!.getBoundingClientRect().toJSON(),c=document.querySelector('.conversation')!,style=getComputedStyle(c);return {width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,mainOverflow:document.querySelector('.main')!.scrollWidth>document.querySelector('.main')!.clientWidth,composer:bounds('.composer-wrap'),bar:bounds('.composer-bar'),scroll:bounds('.scroll-area'),sessions:bounds('.session-list'),textWidth:c.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)};});
  assert.equal(m.overflow,false,'page overflow '+width);assert.equal(m.mainOverflow,false,'main overflow '+width);assert.ok(m.composer.height<160,'composer too tall '+width);assert.ok(m.composer.bottom<= (width<701?844:950)+1);metrics.push(m);
  if([390,1440].includes(width)){await page.evaluate(()=>{const el=document.querySelector('.scroll-area')!;el.scrollTop=0;});await page.screenshot({path:join(out,`after-${width}.png`)});}
 }
 pass('eight widths from 320px to 1920px have no horizontal overflow; idle composer remains below 160px');
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'打开会话列表',exact:true}).click();await page.screenshot({path:join(out,'after-sidebar-390.png')});const list=await page.locator('.session-list').boundingBox();assert.ok(list&&list.height>470);await page.getByRole('button',{name:'关闭会话列表',exact:true}).last().click();pass('mobile session list has more than 470px of usable vertical space');
 for(const label of ['上游','模型','推理强度']){const selector=page.getByLabel(label,{exact:true});assert.equal(await selector.isVisible(),true);const rect=await selector.boundingBox();assert.ok(rect&&rect.x>=0&&rect.x+rect.width<=390.5&&rect.y+rect.height<=844.5);}
 assert.equal(await page.locator('.model-settings-sheet').count(),0);
 const palette=await page.evaluate(()=>{const get=(s:string)=>getComputedStyle(document.querySelector(s)!);return{paper:get('.scroll-area').backgroundColor,input:get('.composer').backgroundColor,code:get('.code-block').backgroundColor,font:get('.assistant-message').fontSize,lineHeight:get('.assistant-message').lineHeight};});assert.notEqual(palette.paper,palette.input);assert.notEqual(palette.paper,palette.code);assert.notEqual(palette.input,palette.code);assert.equal(palette.font,'17px');
 pass('all three mobile selectors stay visible directly; input, code and answer have distinct neutral surfaces with 17px body text');
 await page.setViewportSize({width:390,height:440});await page.getByRole('textbox',{name:'消息',exact:true}).fill('键盘展开时\n仍然可以继续输入\n不会挤走发送按钮');await page.waitForTimeout(120);const send=await page.getByRole('button',{name:'发送消息',exact:true}).boundingBox();assert.ok(send&&send.y+send.height<=440);assert.ok((await page.locator('.scroll-area').boundingBox())!.height>100);pass('reduced-height keyboard simulation retains readable conversation space and an on-screen send button');
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('');await page.setViewportSize({width:1440,height:950});await page.getByRole('button',{name:'收起会话列表',exact:true}).click();await page.reload();await page.getByRole('button',{name:'显示会话列表',exact:true}).waitFor();assert.equal(await page.locator('.sidebar').isVisible(),false);await page.getByRole('button',{name:'显示会话列表',exact:true}).click();pass('desktop sidebar can collapse for more reading space and remembers the choice');
 for(const theme of ['jade','ocean','violet','sand','graphite']){await page.evaluate(value=>{localStorage.setItem('pa.appearance',value);window.dispatchEvent(new StorageEvent('storage',{key:'pa.appearance',newValue:value}));},theme);await page.waitForTimeout(60);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);}
 await page.screenshot({path:join(out,'after-graphite-1440.png')});pass('all five existing skins remain usable without overflow');
 assert.deepEqual(errors,[]);pass('zero browser JavaScript errors');
 writeFileSync(join(out,'fixture-acceptance.json'),JSON.stringify({state:'passed',checks,metrics,scope:'HTTP and deterministic FakeRpc event fixture in '+(useWebKit?'WebKit':'Chrome')+'. Desktop engine with viewport emulation; no production model request or physical iPhone claim.'},null,2)+'\n');
 console.log('NATIVE_UI_ACCEPTANCE',JSON.stringify({state:'passed',checks:checks.length,metrics}));
}catch(error:any){await page.screenshot({path:join(out,'fixture-failure.png')}).catch(()=>{});writeFileSync(join(out,'fixture-acceptance.json'),JSON.stringify({state:'failed',error:error.message,checks,metrics,errors},null,2));throw error;}
finally{await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
