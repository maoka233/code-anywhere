import {createServer} from 'node:http';import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import assert from 'node:assert/strict';
import {loadConfig,atomicJson} from '../server/config.js';import {PiRpc} from '../server/rpc.js';import {suggestedModel} from '../server/providers.js';import {applyExecutionPolicy} from '../server/execution-policy.js';
const dir=mkdtempSync(join(tmpdir(),'pa-cache-protocol-'));const requests:any[]=[];let cached=128;
const server=createServer(async(req,res)=>{
 const parts:Buffer[]=[];for await(const b of req)parts.push(Buffer.from(b));const body=JSON.parse(Buffer.concat(parts).toString());
 requests.push({path:req.url,effort:body.reasoning_effort,nestedEffort:body.reasoning?.effort,cacheKey:body.prompt_cache_key,session:req.headers.session_id,affinity:req.headers['x-session-affinity']});
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 const event=(type:string,data:any)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
 if(req.url==='/v1/responses'){
  const message={type:'message',id:'msg_test',role:'assistant',status:'completed',content:[{type:'output_text',text:'OK',annotations:[]}]};
  const response={id:'resp_test_'+requests.length,object:'response',model:body.model,status:'in_progress',output:[]};
  event('response.created',{response});event('response.output_item.added',{output_index:0,item:{...message,status:'in_progress',content:[]}});
  event('response.content_part.added',{output_index:0,content_index:0,item_id:message.id,part:{type:'output_text',text:'',annotations:[]}});
  event('response.output_text.delta',{output_index:0,content_index:0,item_id:message.id,delta:'OK'});
  event('response.output_text.done',{output_index:0,content_index:0,item_id:message.id,text:'OK'});
  event('response.output_item.done',{output_index:0,item:message});
  event('response.completed',{response:{...response,status:'completed',output:[message],usage:{input_tokens:20000,input_tokens_details:{cached_tokens:cached},output_tokens:4,output_tokens_details:{reasoning_tokens:1},total_tokens:20004}}});res.end();
 }else{
  const chunk=(delta:any,reason:string|null)=>res.write('data: '+JSON.stringify({id:'chat_test',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason:reason}]})+'\n\n');chunk({role:'assistant',content:'OK'},null);chunk({},'stop');
  res.write('data: '+JSON.stringify({id:'chat_test',object:'chat.completion.chunk',created:1,model:body.model,choices:[],usage:{prompt_tokens:20000,prompt_tokens_details:{cached_tokens:cached},completion_tokens:4,completion_tokens_details:{reasoning_tokens:1},total_tokens:20004}})+'\n\n');res.end('data: [DONE]\n\n');
 }
});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as any).port;
const config=loadConfig({dataDir:dir,defaultProvider:'probe',defaultModel:'grok-4.6'});applyExecutionPolicy(config);const profile=suggestedModel('grok-4.6')!;
const checks:string[]=[],observations:any[]=[];let rpc:PiRpc|undefined;
const pass=(s:string)=>{checks.push(s);console.log('PASS',s);};
async function start(api:string,compat:any){await rpc?.close();atomicJson(join(config.agentDir,'models.json'),{providers:{probe:{api,baseUrl:`http://127.0.0.1:${port}/v1`,apiKey:'dummy-local-only',models:[{id:'grok-4.6',reasoning:true,thinkingLevelMap:profile.thinkingLevelMap,input:['text'],contextWindow:100000,maxTokens:256,compat}]}}});rpc=new PiRpc(config,join(dir,'daily'),join(dir,'sessions','same.jsonl'),'probe','grok-4.6','low');await rpc.request('get_state');}
async function send(level:string,value:number){cached=value;await rpc!.request('set_thinking_level',{level});const done=new Promise<any>((resolve,reject)=>{let last:any;const timeout=setTimeout(()=>{rpc!.off('event',onEvent);reject(Error('fixture timeout'));},10000);function onEvent(e:any){if(e.type==='message_end'&&e.message?.role==='assistant')last=e.message;if(e.type==='agent_settled'){clearTimeout(timeout);rpc!.off('event',onEvent);resolve(last);}}rpc!.on('event',onEvent);});await rpc!.request('prompt',{message:'Reply OK without tools.'});const m=await done;assert.equal(m.stopReason,'stop',m.errorMessage);assert.equal(m.usage.cacheRead,value);observations.push({level,cacheRead:m.usage.cacheRead,request:requests.at(-1)});return requests.at(-1);}
try{
 await start('openai-completions',{supportsReasoningEffort:false,supportsStore:false,supportsDeveloperRole:false});const legacy=await send('high',128);assert.equal(legacy.effort,undefined);assert.equal(legacy.session,undefined);assert.equal(legacy.cacheKey,undefined);pass('legacy real-world flags reproduce high selected but no effort and no stable session sent');
 await start('openai-completions',{supportsReasoningEffort:true,supportsStore:false,supportsDeveloperRole:false,sendSessionAffinityHeaders:true,sessionAffinityFormat:'openai'});const a=await send('low',4096),b=await send('high',8192);assert.equal(a.effort,'low');assert.equal(b.effort,'high');assert.ok(a.session);assert.equal(a.session,b.session);assert.equal(a.affinity,b.affinity);pass('explicit Chat flags send selected effort and a stable session across turns');pass('Pi reports injected cacheRead4096 and8192 unchanged, with no128 cap');
 await start('openai-responses',{supportsReasoningEffort:true,supportsStore:false,supportsDeveloperRole:false,sessionAffinityFormat:'openai'});const c=await send('low',8192),d=await send('xhigh',12288);assert.equal(c.nestedEffort,'low');assert.equal(d.nestedEffort,'xhigh');assert.ok(c.cacheKey);assert.equal(c.cacheKey,d.cacheKey);pass('native Responses sends nested effort and stable prompt_cache_key');pass('Responses usage cacheRead8192 and12288 survives the real Pi parser');
 writeFileSync(join(config.root,'docs/evidence/cache-effort-protocol.json'),JSON.stringify({scope:'Pinned original Pi with deterministic local HTTP fixtures; no real upstream/cache hit claim.',passed:checks.length,checks,observations},null,2)+'\n');
}finally{await rpc?.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
