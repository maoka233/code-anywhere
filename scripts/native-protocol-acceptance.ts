import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {loadConfig,atomicJson} from '../server/config.js';
import {applyExecutionPolicy} from '../server/execution-policy.js';
import {PiRpc} from '../server/rpc.js';
import {suggestedModel} from '../server/providers.js';
const dir=mkdtempSync(join(tmpdir(),'pa-native-protocol-'));
const requests:any[]=[];let mode:'normal'|'hang'='normal';
const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
  if(req.url==='/v1/models'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'grok-4.6'}]}));return;}
  const body=JSON.parse(Buffer.concat(chunks).toString());requests.push({path:req.url,body});
  if(mode==='hang')return;
  if(req.url==='/v1/chat/completions'){
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const chunk=(delta:any,finish_reason:string|null=null)=>res.write('data: '+JSON.stringify({id:'chatcmpl-fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
    chunk({role:'assistant',content:'PROTOCOL_OK'});chunk({},'stop');res.end('data: [DONE]\n\n');
  }else{res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'Unexpected fixture endpoint'}}));}
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=(server.address() as any).port,labels:string[]=[];const pass=(s:string)=>{labels.push(s);console.log('PASS',s);};
let rpc:PiRpc|undefined;
function settled(r:PiRpc){return new Promise<any[]>((resolve,reject)=>{const events:any[]=[];const onEvent=(e:any)=>{events.push(e);if(e.type==='agent_settled'){clearTimeout(timer);r.off('event',onEvent);resolve(events);}};const timer=setTimeout(()=>{r.off('event',onEvent);reject(Error('Native Pi did not settle within the bounded test window'));},15000);r.on('event',onEvent);});}
try{
  const config=loadConfig({dataDir:dir,defaultProvider:'protocol-fixture',defaultModel:'grok-4.6',execution:{maxRetries:0,requestTimeoutMs:1000,idleTimeoutMs:1000}});
  const profile=suggestedModel('grok-4.6');assert.ok(profile);
  atomicJson(join(config.agentDir,'models.json'),{providers:{'protocol-fixture':{api:'openai-completions',baseUrl:`http://127.0.0.1:${port}/v1`,apiKey:'not-a-real-credential',models:[{id:'grok-4.6',name:'Protocol fixture',reasoning:true,thinkingLevelMap:profile.thinkingLevelMap,input:['text'],contextWindow:100000,maxTokens:128}]}}});
  applyExecutionPolicy(config);
  rpc=new PiRpc(config,join(dir,'daily'),join(dir,'sessions','fixture.jsonl'),'protocol-fixture','grok-4.6','low');
  await rpc.request('get_state');
  const levels=await rpc.request('get_available_thinking_levels');assert.deepEqual(levels.levels,['low','medium','high','xhigh']);pass('original Pi RPC exposes only the four configured Grok levels');
  for(const level of ['low','medium','high','xhigh']){
    await rpc.request('set_thinking_level',{level});
    const state=await rpc.request('get_state');assert.equal(state.thinkingLevel,level);
    const done=settled(rpc);await rpc.request('prompt',{message:'Reply PROTOCOL_OK. Do not invoke any tools.'});const events=await done;
    const last=requests.at(-1);assert.equal(last.path,'/v1/chat/completions');assert.equal(last.body.reasoning_effort,level,JSON.stringify({level,actual:last.body.reasoning_effort}));assert.ok(events.some(e=>e.type==='message_end'&&e.message?.role==='assistant'&&e.message?.stopReason==='stop'));pass(`native ${level} selection reaches the actual HTTP reasoning_effort field`);
  }
  mode='hang';const before=requests.length,started=Date.now();const done=settled(rpc);await rpc.request('prompt',{message:'Timeout fixture; no tools.'});const events=await done;
  assert.ok(events.some(e=>e.type==='message_end'&&e.message?.role==='assistant'&&e.message.stopReason==='error'));assert.equal(requests.length,before+1);assert.ok(Date.now()-started<8000);pass('native provider timeout settles as an error with no nested or whole-task retry');
  const evidence=join(config.root,'docs/evidence');mkdirSync(evidence,{recursive:true});writeFileSync(join(evidence,'native-protocol.json'),JSON.stringify({passed:labels.length,labels,scope:'Original pinned Pi CLI 0.86.1 and real loopback HTTP; upstream is a deterministic fixture, not Sub or xAI. No real credentials or production model calls.',payloads:requests.map(x=>({path:x.path,model:x.body.model,reasoning_effort:x.body.reasoning_effort}))},null,2)+'\n');
}finally{await rpc?.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
