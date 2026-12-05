/** Real HTTP/SSE and candidate UI, isolated data and project directories.
 * No model requests, native engine tasks or production metadata changes. */
import assert from 'node:assert/strict';import {chromium,webkit,expect} from '@playwright/test';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,existsSync,statSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';import {tmpdir} from 'node:os';import {createServer} from 'node:net';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';
import {FakeRpc} from '../tests/helpers.js';import {FakeChatDriver} from '../tests/claude-chat-helper.js';import {FakeAgyDriver} from '../tests/agy-helper.js';
const engine=process.env.WORKSPACE_UI_BROWSER==='webkit'?'webkit':'chromium';
const root=resolve(process.env.WORKSPACE_RELEASE_ROOT||'.wb-agy-20261004/release'),dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-workspace-ui-')));
const evidence=resolve('.wb-agy-20261004/workspace-create-20261006/ui-'+engine);mkdirSync(evidence,{recursive:true});
const reserve=createServer();await new Promise<void>(r=>reserve.listen(0,'127.0.0.1',r));const port=(reserve.address() as any).port;await new Promise<void>(r=>reserve.close(()=>r()));
const f=await createApp({root,dataDir:join(dir,'data'),port},(_c,_cwd,path)=>new FakeRpc(path),c=>new FakeChatDriver(c),c=>new FakeAgyDriver(c));
await f.app.listen({port,host:'127.0.0.1'});const origin='http://127.0.0.1:'+port;
const pair=newPairCode(f.store,f.config),paired=await f.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code}});assert.equal(paired.statusCode,200);const cookie=paired.cookies[0];
const browser=await(engine==='webkit'?webkit:chromium).launch(engine==='chromium'?{channel:'chrome',headless:true}:{headless:true});
const context=await browser.newContext({serviceWorkers:'block'});await context.addCookies([{name:cookie.name,value:cookie.value,url:origin}]);await context.addInitScript(()=>{localStorage.setItem('pa.sidebarCollapsed','0');localStorage.setItem('pa.emptyAfterWorkspaceRemoval','1');});
const page=await context.newPage(),errors:string[]=[],taskRequests:string[]=[],checks:string[]=[];
page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST'&&/\/api\/(?:sessions|claude-chat|agy-chat)(?:$|\/[^/]+\/(?:commands|send|stop)$)/.test(new URL(r.url()).pathname))taskRequests.push(r.url());});
// Status is unrelated to workspace creation; do not start the installed CLI to render a fixture badge.
await page.route('**/api/agy/status',r=>r.fulfill({json:{installed:true,version:'workspace-fixture',protocolReady:true,authentication:'not_checked',models:[],efforts:[],capabilities:{streamJson:true,nativeResume:true,hookBridge:'observed'}}}));
const dialog=page.getByRole('dialog'),sidebar=page.locator('.app-sidebar');
async function open(){await sidebar.getByRole('button',{name:'添加工作区',exact:true}).click();await expect(dialog).toBeVisible();await expect(page.locator('#workspace-path-help')).toContainText('不存在时会在 Mac 上自动创建');}
async function fill(name:string,path:string){await page.getByLabel('工作区名称',{exact:true}).fill(name);await page.getByLabel('Mac 上的完整路径',{exact:true}).fill(path);}
async function submit(){await dialog.getByRole('button',{name:'添加工作区',exact:true}).click();}
function workspace(path:string){return f.store.workspaces().find(w=>w.path===path);}
const cases=[{url:'/',name:'Pi',toggle:'打开会话列表'},{url:'/claude',name:'Claude',toggle:'打开 Claude 会话列表'},{url:'/antigravity',name:'Antigravity',toggle:'打开 Antigravity 会话列表'}];
try{
 for(const c of cases)for(const width of [390,1280]){
  await page.setViewportSize({width,height:900});await page.goto(origin+c.url);if(width===390)await page.getByRole('button',{name:c.toggle,exact:true}).click();
  const label=c.name+' '+width,path=join(dir,label,'new parent','新项目'),before=f.store.workspaces().length;
  await open();await fill(label,path);assert(!existsSync(path));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:join(evidence,c.name+'-'+width+'.png')});
  await submit();await expect(dialog).toHaveCount(0);assert(statSync(path).isDirectory());const w=workspace(path);assert(w);assert.equal(f.store.workspaces().length,before+1);await expect(sidebar.locator('[data-workspace-id="'+w.id+'"]')).toBeVisible();
  await open();await fill('Duplicate must not rename',path+'/');await submit();await expect(dialog).toHaveCount(0);assert.equal(f.store.workspaces().length,before+1);assert.equal(workspace(path)?.name,label);
  const existing=join(dir,label,'existing');mkdirSync(existing);writeFileSync(join(existing,'keep.txt'),'OWNER CONTENT');await open();await fill(label+' existing',existing);await submit();await expect(dialog).toHaveCount(0);assert.equal(readFileSync(join(existing,'keep.txt'),'utf8'),'OWNER CONTENT');assert(workspace(existing));
  const occupied=join(existing,'keep.txt'),failedName=label+' correction',corrected=join(dir,label,'corrected');await open();await fill(failedName,occupied);await submit();await expect(dialog.getByRole('alert')).toContainText('文件');await expect(page.getByLabel('Mac 上的完整路径',{exact:true})).toHaveValue(occupied);assert(!workspace(occupied));assert.equal(readFileSync(occupied,'utf8'),'OWNER CONTENT');await page.getByLabel('Mac 上的完整路径',{exact:true}).fill(corrected);await submit();await expect(dialog).toHaveCount(0);assert(statSync(corrected).isDirectory());assert.equal(workspace(corrected)?.name,failedName);
  const cancelled=join(dir,label,'cancelled');await open();await fill(label+' cancelled',cancelled);await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(dialog).toHaveCount(0);assert(!existsSync(cancelled));
  await page.reload();if(width===390)await page.getByRole('button',{name:c.toggle,exact:true}).click();await expect(sidebar.locator('[data-workspace-id="'+w.id+'"]')).toBeVisible();
  checks.push(label+': create nested directory, reuse existing, deduplicate, correct file conflict, cancel without writes, persist after reload');console.log('PASS',checks.at(-1));
 }
 for(const table of ['sessions','runs','claude_chats','claude_chat_runs','agy_chats','agy_chat_runs'])assert.equal(f.store.one<any>('SELECT count(*) n FROM '+table).n,0);
 assert.deepEqual(taskRequests,[]);assert.deepEqual(errors,[]);
 writeFileSync(join(evidence,'report.json'),JSON.stringify({status:'passed',engine,checks,taskRequests:0,browserErrors:[],scope:'Isolated real HTTP/SSE; desktop/mobile viewport emulation, not physical iPhone; no real model'},null,2)+'\n');
}catch(e){await page.screenshot({path:join(evidence,'failure.png')});throw e;}finally{await browser.close();await f.app.close();rmSync(dir,{recursive:true,force:true});}
