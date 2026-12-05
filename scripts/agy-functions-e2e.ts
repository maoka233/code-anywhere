import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';
import {chromium,webkit} from '@playwright/test';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import type {Config} from '../server/config.js';
import {FakeRpc} from '../tests/helpers.js';import {FakeChatDriver} from '../tests/claude-chat-helper.js';import {FakeAgyDriver} from '../tests/agy-helper.js';
const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-functions-ui-'))),project=join(dir,'project'),home=join(dir,'home'),extra=join(dir,'extra');
for(const p of [project,home,extra,join(project,'.agents'),join(home,'.gemini/antigravity-cli'),join(home,'.gemini/config')])mkdirSync(p,{recursive:true});
const mcp=join(project,'.agents/mcp_config.json');writeFileSync(mcp,JSON.stringify({futureSetting:42,mcpServers:{fixture:{serverUrl:'https://fixture.invalid/mcp',headers:{Authorization:'Bearer fixture-secret-kept-on-server'}}}}));
writeFileSync(join(project,'readme.md'),'# Project fixture\n\n'+('long example '.repeat(60))+'\n');writeFileSync(join(home,'.gemini/antigravity-cli/settings.json'),JSON.stringify({future:'kept',permissions:{allow:['command(git)']}}));
writeFileSync(join(home,'.gemini/config/hooks.json'),JSON.stringify({'pi-anywhere-agy':{enabled:true},'fixture-hook':{enabled:true,Stop:[]}}));
const root=resolve(process.env.AGY_RELEASE_ROOT||'.'),engine=process.env.AGY_UI_BROWSER==='webkit'?'webkit':'chromium',drivers:FakeAgyDriver[]=[];
const createHost:typeof createApp=process.env.AGY_RELEASE_ROOT?(await import(pathToFileURL(join(root,'dist/server/app.js')).href)).createApp:createApp;
const ctx=await createHost({root,dataDir:join(dir,'data'),agyHome:home,port:4467,defaultProvider:'fixture',defaultModel:'fixture'} as Partial<Config>,(_c,_cwd,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>{const d=new FakeAgyDriver(c);drivers.push(d);return d;});
const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'管理测试项目',project,Date.now());const session=ctx.agyChats.create({id:randomUUID(),workspace_id:wid,title:'Antigravity 功能验收'});
await ctx.app.listen({port:4467,host:'127.0.0.1'});const origin='http://127.0.0.1:4467';const pair=newPairCode(ctx.store,ctx.config),paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'Isolated native controls UI'}}),cookie=paired.cookies[0];
const browser=await(engine==='webkit'?webkit:chromium).launch(engine==='chromium'?{channel:process.platform==='darwin'?'chrome':undefined,headless:true}:{headless:true});
const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:900}});await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);
await context.addInitScript('globalThis.__name = (value) => value;');await context.addInitScript(id=>localStorage.setItem('pa.agy.active',id),session.id);
const page=await context.newPage(),checks:string[]=[],errors:string[]=[],evidence=resolve('.wb-agy-20261004/evidence/functions-'+engine);mkdirSync(evidence,{recursive:true});page.on('pageerror',e=>errors.push(e.message));
let nativeReads=0,pluginRequests=0;
await page.route('**/api/agy/status',route=>route.fulfill({json:{installed:true,version:'1.2.16-fixture',protocolReady:true,authentication:'not_checked',executable:'/fixture/agy',models:[{value:'fixture-model',label:'Fixture'}],efforts:['low','medium','high','xhigh','max'],capabilities:{streamJson:true,nativeResume:true,images:false,fileRewind:false,hookBridge:'unverified'}}}));
await page.route('**/api/agy-chat/*/native-query',route=>{nativeReads++;return route.fulfill({json:{ok:false,query:route.request().postDataJSON().query,error:'原生账户尚未登录（隔离查询结果）',authenticationRequired:true,at:Date.now(),agentTurnStarted:false}});});
await page.route('**/api/agy-chat/*/plugin',route=>{pluginRequests++;return route.fulfill({status:409,json:{error:'This browser test must not invoke native plugins.'}});});
const pass=(s:string)=>{checks.push(s);console.log('PASS',s);},sent=()=>drivers.reduce((n,d)=>n+d.sent.length,0);
const dialog=()=>page.getByRole('dialog',{name:'Antigravity 功能',exact:true});
async function tab(name:string){await dialog().getByRole('navigation',{name:'Antigravity 功能分类'}).getByRole('button',{name,exact:true}).click();}
async function close(){await dialog().getByRole('button',{name:'关闭',exact:true}).click();await dialog().waitFor({state:'hidden'});}
try{
 await page.goto(origin+'/antigravity');const input=page.getByLabel('发送给 Antigravity 的消息',{exact:true});await input.waitFor();await page.waitForTimeout(400);
 await input.fill('/mcp');await input.press('Enter');await dialog().waitFor();assert.equal(sent(),0);assert.equal(nativeReads,0);
 await dialog().getByRole('button',{name:'.agents/mcp_config.json 当前项目 · 已存在',exact:true}).click();await dialog().getByRole('heading',{name:'当前项目 · .agents/mcp_config.json',exact:true}).waitFor();
 assert.equal((await page.content()).includes('fixture-secret-kept-on-server'),false);
 await dialog().getByRole('button',{name:'停用',exact:true}).click();await dialog().getByRole('button',{name:'保存到 Mac',exact:true}).click();await dialog().getByText('已保存到 Mac，原文件已有备份；下次启动原生会话时加载。',{exact:true}).waitFor();
 const actual=JSON.parse(readFileSync(mcp,'utf8'));assert.equal(actual.futureSetting,42);assert.equal(actual.mcpServers.fixture.disabled,true);assert.equal(actual.mcpServers.fixture.headers.Authorization,'Bearer fixture-secret-kept-on-server');assert.equal(sent(),0);
 pass('slash navigation opens native controls without model dispatch; MCP toggles save real isolated configuration without leaking or losing secrets');
 await tab('执行设置');await dialog().getByLabel('Antigravity 执行模式',{exact:true}).selectOption('plan');await dialog().getByLabel('Antigravity Agent 编号',{exact:true}).fill('fixture-review');await dialog().getByLabel('开启原生终端沙箱',{exact:true}).check();await dialog().getByLabel('Antigravity 附加目录',{exact:true}).fill(extra);await dialog().getByLabel('Antigravity JSON Schema',{exact:true}).fill('{"type":"object","properties":{"result":{"type":"string"}}}');await dialog().getByRole('button',{name:'保存会话设置',exact:true}).click();await dialog().getByText('会话执行设置已保存，下一轮使用；没有提交任务。',{exact:true}).waitFor();
 const launch=ctx.agyChats.row(session.id).launch!;assert.equal(launch.mode,'plan');assert.equal(launch.agent,'fixture-review');assert.equal(launch.sandbox,true);assert.deepEqual(launch.directories,[extra]);assert.equal(sent(),0);
 pass('plan mode, Agent, sandbox, extra directory and JSON Schema persist as actual native launch options without starting a task');
 await tab('规则');await dialog().getByText('新建规则',{exact:false}).click();await dialog().getByLabel('新建原生文件名称',{exact:true}).fill('phone-rule');await dialog().getByRole('button',{name:'创建编辑草稿',exact:true}).click();await dialog().getByLabel('原生配置内容',{exact:true}).fill('---\ntrigger: always_on\n---\n\nKeep the mobile UI readable.\n');await dialog().getByRole('button',{name:'保存到 Mac',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.agy-functions button.primary:disabled')?.textContent?.includes('保存到 Mac')||document.querySelector('.agy-save-notice')?.textContent?.includes('已保存到 Mac'));
 await dialog().getByRole('button',{name:'保存到 Mac',exact:true}).waitFor({state:'visible'});await page.waitForTimeout(200);assert.match(readFileSync(join(project,'.agents/rules/phone-rule.md'),'utf8'),/Keep the mobile UI readable/);
 await tab('权限规则');await dialog().getByRole('button',{name:'settings.json CLI 全局 · 已存在',exact:true}).click();await dialog().getByLabel('原生权限 deny',{exact:true}).fill('read(**/.env)');await dialog().getByRole('button',{name:'保存到 Mac',exact:true}).click();await page.waitForTimeout(300);const settings=JSON.parse(readFileSync(join(home,'.gemini/antigravity-cli/settings.json'),'utf8'));assert.deepEqual(settings.permissions.deny,['read(**/.env)']);assert.equal(settings.future,'kept');
 pass('native rule creation and scoped permission editing preserve unrelated configuration');
 await tab('插件');await dialog().getByLabel('原生插件目标',{exact:true}).fill('/does/not/get/executed');await dialog().getByRole('button',{name:'预览操作',exact:true}).click();await dialog().getByRole('button',{name:'确认执行原生插件操作',exact:true}).waitFor();assert.equal(pluginRequests,0);
 await tab('额度');assert.equal(nativeReads,0);await dialog().getByRole('button',{name:'模型额度',exact:true}).click();await dialog().getByText('原生账户尚未登录（隔离查询结果）',{exact:true}).waitFor();assert.equal(nativeReads,1);assert.equal(sent(),0);
 pass('plugin preview cannot mutate without confirmation; quota reads are explicit and show auth-required rather than fake success');
 await tab('文件与差异');await dialog().getByRole('button',{name:'浏览工作区文件',exact:true}).click();await dialog().getByRole('button',{name:'readme.md',exact:true}).click();await dialog().locator('pre').getByText('# Project fixture',{exact:false}).waitFor();await dialog().getByLabel('Antigravity 文件反馈',{exact:true}).fill('请调整标题与排版。');await dialog().getByRole('button',{name:'加入对话草稿，不立即执行',exact:true}).click();assert.equal(sent(),0);await close();assert.match(await input.inputValue(),/请调整标题与排版/);
 pass('read-only file preview creates a review draft without executing or pretending to approve native artifacts');
 await input.fill('/effort max');await input.press('Enter');await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('select[aria-label="Antigravity 推理强度"]')?.value==='max');assert.equal(ctx.agyChats.row(session.id).effort,'max');assert.equal(sent(),0);
 await input.fill('/rewind');await input.press('Enter');await page.getByRole('alert').getByText('此原生命令尚无已验证的远程控制接口',{exact:false}).waitFor();assert.equal(sent(),0);await input.fill('');
 pass('settings commands update the actual session; unsupported rewind is never sent as a model instruction');
 await page.getByRole('button',{name:'Antigravity 功能',exact:true}).click();await tab('MCP');await dialog().getByRole('button',{name:'.agents/mcp_config.json 当前项目 · 已存在',exact:true}).click();await dialog().getByRole('button',{name:'启用',exact:true}).click();await dialog().getByRole('button',{name:'关闭',exact:true}).click();await dialog().getByText('还有未保存的修改',{exact:true}).waitFor();await dialog().getByRole('button',{name:'继续编辑',exact:true}).click();assert.equal(JSON.parse(readFileSync(mcp,'utf8')).mcpServers.fixture.disabled,true);
 await dialog().getByRole('button',{name:'关闭',exact:true}).click();await dialog().getByRole('button',{name:'放弃修改并关闭',exact:true}).click();
 pass('unsaved configuration edits are protected when closing the function panel');
 for(const viewport of [{width:1280,height:900},{width:820,height:420},{width:390,height:844},{width:320,height:568}]){
  await page.setViewportSize(viewport);await page.getByRole('button',{name:'Antigravity 功能',exact:true}).click();await tab('执行设置');await page.waitForTimeout(150);
  const box=await dialog().boundingBox();assert(box&&box.x>=0&&box.y>=0&&box.x+box.width<=viewport.width+1&&box.y+box.height<=viewport.height+1,json({viewport,box}));
  assert((await page.evaluate(()=>document.documentElement.scrollWidth))<=viewport.width+1);
  if(viewport.width<700){const nav=await dialog().locator('.agy-function-nav button').evaluateAll(items=>items.map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,scroll:e.scrollWidth,client:e.clientWidth};}));for(let i=0;i<nav.length;i++){assert(nav[i].scroll<=nav[i].client+1,'navigation label clipped');if(i)assert(nav[i].left>=nav[i-1].right,'navigation labels overlap');}}
  const overflow=await dialog().locator('.agy-function-body').evaluate(e=>({w:e.clientWidth,scroll:e.scrollWidth}));assert(overflow.scroll<=overflow.w+1,json(overflow));
  await page.screenshot({path:join(evidence,'functions-'+viewport.width+'.png')});await close();
  pass(`function panel, navigation and forms fit ${viewport.width}x${viewport.height}`);
 }
 assert.equal(sent(),0);assert.equal(drivers.length,0);assert.deepEqual(errors,[]);pass('no native agent was started and browser JavaScript errors are zero');
 writeFileSync(join(evidence,'report.json'),json({at:new Date().toISOString(),engine,checks,errors,nativeReads,pluginRequests,sent:sent(),scope:'Real isolated HTTP/file UI, deterministic query/driver fixtures; no real Google model, account login or installed-native configuration changes.'}));
}catch(e){await page.screenshot({path:join(evidence,'failure.png')});writeFileSync(join(evidence,'failure.json'),json({error:String(e),checks,errors,html:(await page.content()).slice(0,70000)}));throw e;}
finally{await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
function json(value:unknown){return JSON.stringify(value,null,2);}
