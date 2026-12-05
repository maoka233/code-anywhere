import { chromium } from '@playwright/test';
import { createApp } from '../server/app.js';
import { FakeRpc } from '../tests/helpers.js';
import { newPairCode } from '../server/auth.js';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'pa-e2e-')),instances:FakeRpc[]=[];
const ctx=await createApp({dataDir:dir,port:4319,defaultProvider:'fixture',defaultModel:'fixture-model'},(_c,_cwd,path)=>{const r=new FakeRpc(path);instances.push(r);const request=r.request.bind(r);let timer:ReturnType<typeof setTimeout>|undefined;r.request=async(type,args)=>{
 if(type==='abort'){clearTimeout(timer);r.message({role:'assistant',content:[],stopReason:'error',errorMessage:'This operation was aborted',timestamp:Date.now()});r.emit('event',{type:'agent_end',messages:[],willRetry:false});r.emit('event',{type:'agent_settled'});return {};}
 const result=await request(type,args);if(type==='prompt'){timer=setTimeout(()=>{if(r.alive)r.finish();},1500);timer.unref();}return result;};return r;});
await ctx.app.listen({host:'127.0.0.1',port:4319});
const browser=await chromium.launch({channel:process.platform==='darwin'?'chrome':undefined,headless:true});
const context=await browser.newContext({viewport:{width:1440,height:950}}),page=await context.newPage();
const errors:string[]=[];page.on('response',r=>{if(r.url().includes('/api/events')&&r.status()!==200)console.log('SSE_HTTP',r.status());});page.on('pageerror',e=>errors.push(e.message));const evidence=join(ctx.config.root,'docs/evidence');mkdirSync(evidence,{recursive:true});
let checks=0;const labels:string[]=[];const pass=(label:string)=>{checks++;labels.push(label);console.log('PASS',label);};
try{
 await page.goto('http://127.0.0.1:4319');await page.getByRole('button',{name:'连接我的 Mac',exact:true}).waitFor();pass('unauthenticated page requires pairing');
 const pair=newPairCode(ctx.store,ctx.config);await page.getByLabel('输入 Mac 上的配对码').fill(pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();await page.getByText('想做的事，').waitFor();pass('pairing and real HTTP session bootstrap');
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('验证界面断线恢复（受控测试，不调用上游模型）');await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.waitForTimeout(350);await context.setOffline(true);await page.waitForTimeout(2000);await context.setOffline(false);await page.evaluate(()=>window.dispatchEvent(new Event('online')));await page.getByText('Fixture completed',{exact:true}).waitFor({timeout:15000});pass('network loss does not cancel server task; state catches up');
 assert.equal(instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='prompt').length,0),1);pass('one user submit produced one Pi dispatch');
 const firstId=ctx.store.sessions()[0].id;await page.getByRole('textbox',{name:'消息',exact:true}).fill('这个草稿应在切换后保留');
 await page.locator('button.new-chat').click();await page.getByText('想做的事，').waitFor();await page.getByRole('navigation',{name:'会话列表'}).getByRole('button').filter({hasText:'验证界面断线恢复'}).click();await page.waitForTimeout(300);assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),'这个草稿应在切换后保留');pass('session switching preserves draft');
 await page.locator('input[type=file]').setInputFiles({name:'acceptance.txt',mimeType:'text/plain',buffer:Buffer.from('attachment data')});await page.getByRole('button',{name:'移除附件 acceptance.txt',exact:true}).waitFor();assert.equal(ctx.store.attachments(firstId).length,1);pass('attachment uploaded to Mac-side storage');
 await page.getByRole('button',{name:'结果',exact:true}).click();await page.getByText('文件与附件').waitFor();await page.getByRole('button',{name:'关闭结果面板',exact:true}).last().click();pass('real result panel opens and closes');
 await page.getByTitle('重命名会话',{exact:true}).click();await page.getByLabel('会话名称',{exact:true}).fill('验收会话');await page.getByRole('button',{name:'保存',exact:true}).click();await page.getByRole('navigation',{name:'会话列表'}).getByRole('button').filter({hasText:'验收会话'}).waitFor();pass('session title persists through API');
 for(const width of [320,375,390,430,1024,1440]){await page.setViewportSize({width,height:width<701?844:950});await page.waitForTimeout(120);const overflow=await page.evaluate(()=>({body:document.documentElement.scrollWidth>innerWidth,main:(()=>{const e=document.querySelector('.main')!;return e.scrollWidth>e.clientWidth;})()}));assert.equal(overflow.body,false,'body overflow '+width);assert.equal(overflow.main,false,'main overflow '+width);pass('layout does not overflow at '+width+'px');if(width===390)await page.screenshot({path:join(evidence,'ui-fixture-mobile.png')});if(width===1440)await page.screenshot({path:join(evidence,'ui-fixture-desktop.png')});}
 await page.reload();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();await page.getByText('Fixture completed',{exact:true}).waitFor();assert.equal(ctx.store.runs(firstId).length,1);pass('refresh restores original history without replay');
 const statusRpc=instances.find(r=>r.path===ctx.store.session(firstId)!.pi_path)!;
 statusRpc.message({role:'assistant',content:[],stopReason:'aborted',errorMessage:'This operation was aborted',timestamp:Date.now()});
 await page.getByRole('status').filter({hasText:'本次生成已停止'}).waitFor();assert.equal(await page.locator('.message-stopped .inline-error').count(),0);await page.getByText('查看停止详情',{exact:true}).click();await page.locator('.message-stopped pre').filter({hasText:'This operation was aborted'}).waitFor();pass('native abort displays neutral Chinese status with original details');
 statusRpc.message({role:'assistant',content:[],stopReason:'error',errorMessage:'Fixture upstream failure',timestamp:Date.now()});
 await page.locator('.inline-error').filter({hasText:'Fixture upstream failure'}).waitFor();pass('genuine upstream failures remain visible as errors');
 await page.getByRole('button',{name:'会话选项',exact:true}).click();await page.getByRole('menuitem',{name:'归档会话',exact:true}).click();await page.waitForTimeout(200);assert.equal(ctx.store.session(firstId)?.archived,1);pass('archive preserves native session');
 const previousActive=await page.evaluate(()=>localStorage.getItem('pa.active'));
 const loadedNewSession=page.waitForResponse(r=>r.url().endsWith('/snapshot')&&!r.url().includes(previousActive!));
 await page.locator('button.new-chat').click();await loadedNewSession;await page.getByText('想做的事，').waitFor();
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('验证主动停止：兼容上游 error 形态，不调用真实模型');await page.getByRole('button',{name:'发送消息',exact:true}).click();
 await page.locator('.user-message').filter({hasText:'验证主动停止：兼容上游 error 形态，不调用真实模型'}).waitFor();
 await page.getByRole('button',{name:'停止',exact:true}).click();await page.getByRole('status').filter({hasText:'本次生成已停止'}).waitFor();
 assert.equal(ctx.store.runs(ctx.store.sessions()[0].id)[0].state,'cancelled');assert.equal(await page.locator('.message-stopped .inline-error').count(),0);pass('explicit stop localizes provider error-shaped abort using its cancelled run');
 assert.deepEqual(errors,[]);pass('zero browser JavaScript errors');
 writeFileSync(join(evidence,'browser-fixture.json'),JSON.stringify({checks,passed:checks,labels,simulation:'UI transport fixture only; not a real model or physical phone test'},null,2)+'\n');
 console.log(JSON.stringify({checks,passed:checks,evidence}));
}catch(e){await page.screenshot({path:join(evidence,'ui-failure.png')});throw e;}finally{await browser.close();await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
