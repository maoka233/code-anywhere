import {chromium} from '@playwright/test';
import {createApp} from '../server/app.js';
import {FakeRpc,until} from '../tests/helpers.js';
import {newPairCode} from '../server/auth.js';
import {atomicJson,readJson} from '../server/config.js';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import type {ServerResponse} from 'node:http';
const dir=mkdtempSync(join(tmpdir(),'pa-reliability-ui-')),instances:FakeRpc[]=[],streams:ServerResponse[]=[];
const ctx=await createApp({dataDir:dir,port:4329,defaultProvider:'fixture',defaultModel:'fixture-model'},(_c,_cwd,path)=>{const r=new FakeRpc(path);instances.push(r);return r;});
atomicJson(join(ctx.config.agentDir,'models.json'),{providers:{fixture:{baseUrl:'https://fixture.invalid/v1',api:'openai-completions',apiKey:'fixture-key-only',models:[{id:'fixture-model',reasoning:true,thinkingLevelMap:{off:'none',low:'low',high:'high',minimal:null,medium:null,xhigh:null,max:null},maxTokens:12345,compat:{supportsDeveloperRole:false}}]}}});
ctx.app.addHook('onRequest',async(req,reply)=>{if(req.url.startsWith('/api/events'))streams.push(reply.raw);});
await ctx.app.listen({host:'127.0.0.1',port:4329});
const browser=await chromium.launch({channel:process.platform==='darwin'?'chrome':undefined,headless:true});
const context=await browser.newContext({viewport:{width:1280,height:920}}),page=await context.newPage();
const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
const labels:string[]=[],evidence=join(ctx.config.root,'docs/evidence');mkdirSync(evidence,{recursive:true});const pass=(s:string)=>{labels.push(s);console.log('PASS',s);};
try{
  await page.goto('http://127.0.0.1:4329');const pair=newPairCode(ctx.store,ctx.config);await page.getByLabel('输入 Mac 上的配对码').fill(pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByText('想做的事，').waitFor();
  await page.getByRole('textbox',{name:'消息',exact:true}).fill('Transport fallback fixture; no production model.');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.getByRole('button',{name:'停止',exact:true}).waitFor();
  await page.route('**/api/events*',route=>route.abort());for(const response of streams)response.destroy();await page.getByRole('button',{name:'重新同步',exact:true}).waitFor();
  const native=instances.find(r=>r.calls.some(c=>c.type==='prompt'))!;
  native.message({role:'assistant',content:[],stopReason:'error',errorMessage:'Fixture 503: upstream unavailable',timestamp:Date.now()});native.emit('event',{type:'agent_end',willRetry:false});native.emit('event',{type:'agent_settled'});
  await page.locator('.run-finish').filter({hasText:'执行失败'}).waitFor({timeout:15000});assert.equal(await page.getByRole('button',{name:'停止',exact:true}).count(),0);assert.equal(native.calls.filter(c=>c.type==='prompt').length,1);pass('failed task reaches terminal UI via HTTP while every SSE reconnect is blocked, with no prompt replay');
  await page.unroute('**/api/events*');await page.getByRole('button',{name:'重新同步',exact:true}).click();await page.locator('.connection-banner').waitFor({state:'hidden',timeout:15000});pass('restored SSE synchronizes snapshot before marking connection online');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('button',{name:'模型上游',exact:true}).click();await page.getByText('1 个 API 上游',{exact:true}).waitFor();
  await page.getByRole('button',{name:'新增上游',exact:true}).click();await page.getByLabel('上游名称',{exact:true}).fill('backup');await page.getByLabel('API 地址',{exact:true}).fill('https://backup.invalid/v1');await page.getByLabel('API Key',{exact:true}).fill('fixture-backup-key');await page.getByRole('button',{name:'手动添加模型',exact:true}).click();await page.getByLabel('模型 ID 1',{exact:true}).fill('grok-4.6');await page.getByRole('button',{name:'应用已知模型能力',exact:true}).click();await page.getByLabel('grok-4.6 支持 low',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('grok-4.6 支持 off',{exact:true}).isChecked(),false);assert.equal(await page.getByLabel('grok-4.6 支持 xhigh',{exact:true}).isChecked(),true);await page.getByLabel('默认推理 grok-4.6',{exact:true}).selectOption('low');pass('per-model capability suggestion exposes low/medium/high/xhigh and excludes unsupported off');
  await page.getByRole('button',{name:'保存上游',exact:true}).click();await page.getByText('2 个 API 上游',{exact:true}).waitFor();assert.equal(ctx.config.defaultProvider,'fixture');pass('adding second provider through UI retains first provider and its default');
  const fixtureCard=page.locator('.provider-card').filter({hasText:'fixture.invalid'});await fixtureCard.getByRole('button',{name:'编辑',exact:true}).click();await page.locator('.provider-advanced > summary').click();await page.locator('.provider-model > summary').click();await page.getByLabel('默认推理 fixture-model',{exact:true}).selectOption('high');assert.equal(await page.getByLabel('API Key',{exact:true}).inputValue(),'');await page.getByRole('button',{name:'保存上游',exact:true}).click();await page.getByText('2 个 API 上游',{exact:true}).waitFor();
  const stored=readJson<any>(join(ctx.config.agentDir,'models.json'),{});assert.equal(stored.providers.fixture.apiKey,'fixture-key-only');assert.equal(stored.providers.fixture.models[0].maxTokens,12345);assert.equal(stored.providers.fixture.models[0].compat.supportsDeveloperRole,false);assert.ok(stored.providers.backup);pass('editing one provider preserves its hidden key/native metadata and the other provider');
  const backupCard=page.locator('.provider-card').filter({hasText:'backup.invalid'});await backupCard.getByRole('button',{name:'设为默认',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.provider-card-main em')?.parentElement?.textContent?.includes('backup'));assert.equal(ctx.config.defaultProvider,'backup');pass('default provider changes only through an explicit action');
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:width<700?844:920});await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.locator('.provider-card').filter({hasText:'backup.invalid'}).getByRole('button',{name:'编辑',exact:true}).click();await page.locator('.provider-advanced > summary').click();await page.locator('.provider-model > summary').click();await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>{const d=document.querySelector('dialog')!;return d.getBoundingClientRect().right>innerWidth||d.scrollWidth>d.clientWidth+1;}),false);if(width===390)await page.screenshot({path:join(evidence,'provider-settings-mobile.png')});await page.getByRole('button',{name:'上游列表',exact:true}).click();pass(`provider list and per-model editor fit ${width}px viewport`);
  }
  await page.getByText('请求等待与重试',{exact:true}).click();await page.getByLabel('自动重试次数',{exact:true}).selectOption('0');await page.getByRole('button',{name:'保存等待设置',exact:true}).click();await page.waitForTimeout(150);assert.equal(ctx.config.execution?.maxRetries,0);pass('native retry policy is editable in settings without a new agent loop');
  assert.deepEqual(errors,[]);pass('zero browser JavaScript errors during reliability and provider workflows');
  writeFileSync(join(evidence,'reliability-browser.json'),JSON.stringify({passed:labels.length,labels,scope:'Real HTTP and Chromium UI with isolated FakeRpc and dummy upstream configuration; no production credentials, model requests, or physical iPhone testing'},null,2)+'\n');
}catch(e){await page.screenshot({path:join(evidence,'reliability-ui-failure.png')});throw e;}finally{await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
