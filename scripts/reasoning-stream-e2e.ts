/** Original pinned Pi + localhost protocol fixtures + Chromium. No production
 * model, credentials, conversations or provider settings are used. */
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from '@playwright/test';
import {createApp} from '../server/app.js';
import {atomicJson} from '../server/config.js';
import {newPairCode} from '../server/auth.js';
import {messageContent} from '../shared/message-content.js';
import {textOf} from '../shared/projection.js';

type Mode='phases'|'chat'|'reconnect'|'tools';
let mode:Mode='phases',release:()=>void=()=>{},requests=0,toolTurn=0;
const REASON='REASONING_FIXTURE_仅用于分类验收';
const COMMENT='COMMENTARY_FIXTURE_正在检查本地示例';
const ANSWER='ANSWER_FIXTURE_正文正常。I should explain this example clearly.';
const requestsSeen:any[]=[],eventsSeen:any[]=[];
const dir=mkdtempSync(join(tmpdir(),'pa-reasoning-stream-'));
const notePath=join(dir,'daily','fixture-note.txt');
const upstream=createServer(async(req,res)=>{
  const parts:Buffer[]=[];for await(const part of req)parts.push(Buffer.from(part));
  const body=JSON.parse(Buffer.concat(parts).toString());const selected=mode;const n=++requests;
  requestsSeen.push({path:req.url,mode:selected,model:body.model});
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.flushHeaders();
  const hold=()=>new Promise<void>(resolve=>{release=resolve;res.once('close',resolve);});
  if(req.url==='/v1/chat/completions'){
    const chunk=(delta:any,finish_reason:string|null=null)=>res.write('data: '+JSON.stringify({id:'chat-fixture-'+n,object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
    chunk({role:'assistant',reasoning_content:REASON});await hold();if(res.destroyed)return;
    chunk({content:ANSWER});chunk({},'stop');res.end('data: [DONE]\n\n');return;
  }
  const event=(type:string,data:any)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
  const response={id:'resp_fixture_'+n,object:'response',model:body.model,status:'in_progress',output:[]};
  const output:any[]=[];event('response.created',{response});
  const reasoning={type:'reasoning',id:'rs_'+n,summary:[{type:'summary_text',text:REASON}],encrypted_content:'synthetic-opaque-fixture'};
  event('response.output_item.added',{output_index:0,item:{...reasoning,summary:[]}});
  event('response.reasoning_summary_text.delta',{output_index:0,item_id:reasoning.id,summary_index:0,delta:REASON});
  if(selected!=='tools'){await hold();if(res.destroyed)return;}
  event('response.reasoning_summary_part.done',{output_index:0,item_id:reasoning.id,summary_index:0,part:{type:'summary_text',text:REASON}});
  event('response.output_item.done',{output_index:0,item:reasoning});output.push(reasoning);
  const textItem=async(index:number,text:string,phase:'commentary'|'final_answer')=>{
    const barrier=selected==='phases'?hold():undefined;
    const item={type:'message',id:'msg_'+n+'_'+index,role:'assistant',phase,status:'completed',content:[{type:'output_text',text,annotations:[]}]};
    event('response.output_item.added',{output_index:index,item:{...item,status:'in_progress',content:[]}});
    event('response.content_part.added',{output_index:index,item_id:item.id,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
    for(const delta of [text.slice(0,10),text.slice(10)]){event('response.output_text.delta',{output_index:index,item_id:item.id,content_index:0,delta});await delay(70);}
    if(barrier)await barrier;
    event('response.output_text.done',{output_index:index,item_id:item.id,content_index:0,text});
    event('response.output_item.done',{output_index:index,item});output.push(item);
  };
  if(selected==='tools'&&toolTurn++===0){
    await textItem(1,COMMENT,'commentary');
    const item={type:'function_call',id:'fc_'+n,call_id:'call_'+n,name:'read',arguments:JSON.stringify({path:notePath}),status:'completed'};
    event('response.output_item.added',{output_index:2,item:{...item,arguments:'',status:'in_progress'}});
    event('response.function_call_arguments.delta',{output_index:2,item_id:item.id,delta:item.arguments});
    event('response.function_call_arguments.done',{output_index:2,item_id:item.id,arguments:item.arguments});
    event('response.output_item.done',{output_index:2,item});output.push(item);
  }else{
    if(selected!=='tools')await textItem(1,COMMENT,'commentary');
    await textItem(selected==='tools'?1:2,ANSWER,'final_answer');
  }
  event('response.completed',{response:{...response,status:'completed',output,usage:{input_tokens:200,output_tokens:40,total_tokens:240,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:10}}}});res.end();
});
await new Promise<void>(r=>upstream.listen(0,'127.0.0.1',r));
const upstreamPort=(upstream.address() as any).port;
// Select a free test-only listener. The host's Origin validation needs its actual port.
const reserve=createServer();await new Promise<void>(r=>reserve.listen(0,'127.0.0.1',r));const port=(reserve.address() as any).port;await new Promise<void>(r=>reserve.close(()=>r()));
const ctx=await createApp({dataDir:dir,port,defaultProvider:'fixture',defaultModel:'phase-responses',defaultThinking:'low',execution:{maxRetries:0,requestTimeoutMs:30000,idleTimeoutMs:25000}});
const base={reasoning:true,input:['text'],contextWindow:100000,maxTokens:2048,thinkingLevelMap:{off:null,minimal:null,low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:null}};
atomicJson(join(ctx.config.agentDir,'models.json'),{providers:{fixture:{api:'openai-responses',baseUrl:`http://127.0.0.1:${upstreamPort}/v1`,apiKey:'localhost-fixture-not-a-key',models:[{...base,id:'phase-responses'},{...base,id:'reasoning-chat',api:'openai-completions',compat:{supportsStore:false,supportsDeveloperRole:false,supportsReasoningEffort:true}}]}}});
writeFileSync(notePath,'TOOL_NOTE_FIXTURE\n');await ctx.app.listen({host:'127.0.0.1',port});
const browser=await chromium.launch({channel:'chrome',headless:true});
const context=await browser.newContext({viewport:{width:1280,height:940}});const page=await context.newPage();
await page.addInitScript(()=>{(window as any).__name=(f:any)=>f;Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{(window as any).__copiedAnswer=text;}}});});
const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
const evidence=join(ctx.config.root,'docs/evidence/reasoning-client-20260922');mkdirSync(evidence,{recursive:true});
const checks:string[]=[];const pass=(s:string)=>{checks.push(s);console.log('PASS',s);};
async function until(fn:()=>boolean,ms=15000){const start=Date.now();while(!fn()){if(Date.now()-start>ms)throw Error('Fixture condition timeout');await delay(25);}}
async function fresh(title:string,model='phase-responses'){
  const id=await page.evaluate(async({title,id})=>{const ws=await(await fetch('/api/workspaces')).json();const r=await fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,workspace_id:ws[0].id,title})});if(!r.ok)throw Error('Fixture session failed');localStorage.setItem('pa.active',id);return id;},{title,id:randomUUID()});
  await page.reload();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();
  await page.waitForFunction(()=>{const s=document.querySelector('select[aria-label="模型"]');return s&&!s.hasAttribute('disabled');});
  if(model!=='phase-responses'){await page.getByLabel('模型',{exact:true}).selectOption(model);await page.waitForFunction(()=>!document.querySelector('select[aria-label="模型"]')?.hasAttribute('disabled'));}
  const native=ctx.manager.runtimes.get(id);assert.ok(native?.rpc.pid,'test must use the original native Pi process, not FakeRpc');native.rpc.on('event',(e:any)=>{if(e.type==='message_update'||e.type==='message_end')eventsSeen.push({session:id,...e});});return id;
}
async function send(){await page.getByRole('textbox',{name:'消息',exact:true}).fill('Synthetic protocol check only. Follow the fixture response.');await page.getByRole('button',{name:'发送消息',exact:true}).click();}
async function waitComplete(){await page.locator('.run-finish').filter({hasText:'已完成'}).waitFor({timeout:25000});}
async function checkBody(){assert.equal(await page.locator('.assistant-message .markdown').last().innerText(),ANSWER);assert.ok(!(await page.locator('.assistant-message .markdown').allInnerTexts()).join('\n').includes(REASON));assert.ok(!(await page.locator('.assistant-message .markdown').allInnerTexts()).join('\n').includes(COMMENT));}
const report:any={scope:'Pinned original Pi 0.86.1 RPC, deterministic localhost Responses/Chat fixtures and Chromium. No real provider traffic or physical iPhone/WKWebView test.',checks};
try{
  await page.goto(`http://127.0.0.1:${port}`);const pair=newPairCode(ctx.store,ctx.config);await page.getByLabel('输入 Mac 上的配对码').fill(pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();
  const first=await fresh('Reasoning and final phases');await send();await page.locator('[data-content-kind="thinking"]').waitFor();
  assert.equal(await page.locator('.assistant-message .live-text').count(),0);assert.equal(await page.locator('[data-content-kind="thinking"]').evaluate(el=>(el as HTMLDetailsElement).open),false);pass('Responses reasoning streams into a closed reasoning block, never the answer body');
  release();await page.locator('[data-content-kind="commentary"]').waitFor();assert.equal(await page.locator('.assistant-message .live-text').count(),0);assert.equal(ctx.store.runs(first)[0].state,'running');pass('commentary is classified from its first native text delta, with no answer-body flash');
  release();await page.locator('.assistant-message .live-text').waitFor();const liveText=await page.locator('.assistant-message .live-text').innerText();assert.ok(liveText.startsWith('ANSWER_FIX'));assert.ok(!liveText.includes(COMMENT)&&!liveText.includes(REASON));assert.equal(ctx.store.runs(first)[0].state,'running');pass('final answer streams immediately before completion, without buffering the entire response');
  release();await waitComplete();await checkBody();assert.equal(await page.locator('[data-content-kind="commentary"]').innerText(),'执行说明');pass('signed commentary and final answer are separate after native message completion; neither is mislabeled as the other');
  await page.getByRole('button',{name:'复制回答',exact:true}).click();assert.equal(await page.evaluate(()=>(window as any).__copiedAnswer),ANSWER);pass('copy includes only the answer and preserves legitimate I should prose');
  const nativePath=ctx.store.session(first)!.pi_path;const nativeBytes=readFileSync(nativePath);
  const end=eventsSeen.filter(e=>e.session===first&&e.type==='message_end'&&e.message.role==='assistant').at(-1).message;
  assert.match(textOf(end.content),/COMMENTARY_FIXTURE/);assert.equal(messageContent(end).text,ANSWER);
  const nativeTextEnds=eventsSeen.filter(e=>e.session===first&&e.assistantMessageEvent?.type==='text_end').map(e=>({keys:Object.keys(e.assistantMessageEvent),hasSignature:!!e.assistantMessageEvent.textSignature}));
  assert.ok(nativeTextEnds.length>=2&&nativeTextEnds.every(e=>e.hasSignature));
  const nativeTextStarts=eventsSeen.filter(e=>e.session===first&&e.assistantMessageEvent?.type==='text_start').map(e=>JSON.parse(e.assistantMessageEvent.textSignature).phase);assert.deepEqual(nativeTextStarts,['commentary','final_answer']);
  report.nativeRpcPhaseBridge={nativeTextStarts,nativeTextEnds,note:'Pinned Pi plus two local in-memory metadata repairs; phase now survives from output_item.added through RPC text_start/delta/end. Native dependency files are unchanged. Unmarked text is not guessed or filtered.'};
  report.beforeAfter={oldTextOf:textOf(end.content),newAnswer:messageContent(end).text};pass('original Pi records prove old flattening merged signed commentary; native history is preserved');
  const count=requests;await page.reload();await page.locator('[data-content-kind="commentary"]').waitFor();await checkBody();assert.equal(requests,count);assert.deepEqual(readFileSync(nativePath),nativeBytes);pass('refresh restores identical classification without replay or native JSONL edits');
  await page.locator('[data-content-kind="commentary"] summary').click();assert.match(await page.locator('[data-content-kind="commentary"]').innerText(),/COMMENTARY_FIXTURE/);await page.locator('[data-content-kind="commentary"] summary').click();pass('execution commentary is still available by explicit expansion, not deleted');
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:join(evidence,'separated-mobile.png')});await page.setViewportSize({width:1280,height:940});pass('390px mobile layout remains within the viewport');
  mode='chat';await fresh('Chat reasoning channel','reasoning-chat');await send();await page.locator('[data-content-kind="thinking"]').waitFor();assert.equal(await page.locator('.assistant-message .live-text').count(),0);release();await waitComplete();await checkBody();assert.equal(await page.locator('[data-content-kind="commentary"]').count(),0);pass('native Chat Completions reasoning_content remains separate and unsigned answer text is preserved');
  mode='reconnect';const reconnect=await fresh('Reconnect reasoning phases');const before=requests;await send();await page.locator('[data-content-kind="thinking"]').waitFor();await context.setOffline(true);release();await until(()=>ctx.store.runs(reconnect)[0]?.state==='completed');await context.setOffline(false);await waitComplete();await checkBody();await page.locator('[data-content-kind="commentary"]').waitFor();assert.equal(requests,before+1);pass('offline during reasoning then reconnect restores completed phases with exactly one model request');
  mode='tools';toolTurn=0;const tool=await fresh('Native read plus phases');const beforeTools=requests;await send();await waitComplete();await checkBody();assert.equal(requests,beforeTools+2);const transcript=readFileSync(ctx.store.session(tool)!.pi_path,'utf8');assert.match(transcript,/TOOL_NOTE_FIXTURE/);assert.ok(eventsSeen.some(e=>e.session===tool&&e.message?.role==='toolResult'));pass('real native read tool executes once in the isolated workspace; continuation retains distinct commentary and answer');
  assert.deepEqual(errors,[]);pass('zero browser JavaScript errors');await page.screenshot({path:join(evidence,'separated-desktop.png')});report.state='passed';
}catch(e:any){report.state='failed';report.error=e.message;await page.screenshot({path:join(evidence,'failure.png')}).catch(()=>{});throw e;}
finally{
  release();await context.setOffline(false).catch(()=>{});await browser.close();await ctx.app.close();upstream.closeAllConnections();await new Promise<void>(r=>upstream.close(()=>r()));rmSync(dir,{recursive:true,force:true});
  report.passed=checks.length;report.requests=requestsSeen;writeFileSync(join(evidence,'native-browser.json'),JSON.stringify(report,null,2)+'\n');console.log('REASONING_STREAM_ACCEPTANCE',JSON.stringify({state:report.state,passed:checks.length,error:report.error}));
}
