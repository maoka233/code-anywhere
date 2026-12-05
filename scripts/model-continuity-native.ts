/** Real pinned Pi CLI, real tools restricted to an owned temp directory, and
 * protocol-faithful localhost upstreams. Never calls production providers. */
import {createServer} from 'node:http';import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import assert from 'node:assert/strict';
import {loadConfig,atomicJson} from '../server/config.js';import {PiRpc} from '../server/rpc.js';import {applyExecutionPolicy} from '../server/execution-policy.js';
const dir=mkdtempSync(join(tmpdir(),'pa-continuity-native-')),counter=join(dir,'daily','executed-once.txt');
const observed:any[]=[],checks:string[]=[],events:any[]=[];let round=0,mode='normal',firstTool=false;
const routes:Record<string,string>={alpha:'openai-completions',beta:'openai-completions',response:'openai-responses',anthropic:'anthropic-messages',google:'google-generative-ai'};
const upstream=createServer(async(req,res)=>{
 try{
  const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));const body=JSON.parse(Buffer.concat(chunks).toString());
  const provider=req.url!.split('/')[1],model=body.model||'same-name',id=++round,api=routes[provider];
  observed.push({provider,api,body,path:req.url});
  if(mode==='error'){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'synthetic unavailable'}}));return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.flushHeaders();
  if(mode==='hang'){const t=setInterval(()=>res.write(': fixture heartbeat\n\n'),200);res.once('close',()=>clearInterval(t));return;}
  const privateText=`PRIVATE_${provider}_${model}_DO_NOT_PROMOTE`,answer=`ANSWER_${provider}_${id}_KNOWN_RESULT`;
  if(api==='openai-completions'){
   const send=(delta:any,finish_reason:any=null)=>res.write('data: '+JSON.stringify({id:'chat-'+id,object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
   send({role:'assistant',reasoning_content:privateText});
   if(!firstTool&&JSON.stringify(body.messages).includes('SYNTH_EXEC_ONCE')){
    firstTool=true;send({tool_calls:[{index:0,id:'call_fixture_once',type:'function',function:{name:'bash',arguments:JSON.stringify({command:`printf 'executed-once\\n' >> '${counter}'; printf 'VERIFIED_TOOL_EVIDENCE'`,timeout:5})}}]});send({},'tool_calls');
   }else{send({content:answer});send({},'stop');}
   res.end('data: [DONE]\n\n');
  }else if(api==='openai-responses'){
   const event=(type:string,data:any)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
   const response={id:'resp_'+id,object:'response',model,status:'in_progress',output:[]};event('response.created',{response});
   const reasoning={type:'reasoning',id:'rs_'+id,summary:[{type:'summary_text',text:privateText}],encrypted_content:'synthetic_encrypted_'+id};
   event('response.output_item.added',{output_index:0,item:{...reasoning,summary:[]}});
   event('response.reasoning_summary_text.delta',{output_index:0,item_id:reasoning.id,summary_index:0,delta:privateText});
   event('response.output_item.done',{output_index:0,item:reasoning});
   const item={type:'message',id:'msg_'+id,role:'assistant',phase:'final_answer',status:'completed',content:[{type:'output_text',text:answer,annotations:[]}]};
   event('response.output_item.added',{output_index:1,item:{...item,status:'in_progress',content:[]}});
   event('response.content_part.added',{output_index:1,item_id:item.id,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
   event('response.output_text.delta',{output_index:1,item_id:item.id,content_index:0,delta:answer});
   event('response.output_item.done',{output_index:1,item});
   event('response.completed',{response:{...response,status:'completed',output:[reasoning,item],usage:{input_tokens:100,output_tokens:50,total_tokens:150,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:20}}}});res.end();
  }else if(api==='anthropic-messages'){
   const event=(type:string,data:any)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
   event('message_start',{message:{id:'msg_'+id,type:'message',role:'assistant',model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:100,output_tokens:0}}});
   event('content_block_start',{index:0,content_block:{type:'thinking',thinking:''}});
   event('content_block_delta',{index:0,delta:{type:'thinking_delta',thinking:privateText}});
   event('content_block_delta',{index:0,delta:{type:'signature_delta',signature:'synthetic_signature_'+id}});event('content_block_stop',{index:0});
   event('content_block_start',{index:1,content_block:{type:'text',text:''}});event('content_block_delta',{index:1,delta:{type:'text_delta',text:answer}});event('content_block_stop',{index:1});
   event('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:50}});event('message_stop',{});res.end();
  }else if(api==='google-generative-ai'){
   res.end('data: '+JSON.stringify({candidates:[{index:0,content:{role:'model',parts:[{thought:true,text:privateText},{text:answer}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:30,thoughtsTokenCount:20,totalTokenCount:150},modelVersion:model})+'\n\n');
  }else throw Error('Unexpected provider '+provider);
 }catch(e:any){res.end();console.error('FIXTURE_PROTOCOL_ERROR',e.message);}
});
await new Promise<void>(r=>upstream.listen(0,'127.0.0.1',r));const port=(upstream.address() as any).port;
const config=loadConfig({dataDir:dir,defaultProvider:'alpha',defaultModel:'same-name',execution:{maxRetries:0,requestTimeoutMs:5000,idleTimeoutMs:3000}});applyExecutionPolicy(config);
const profile={reasoning:true,input:['text','image'],contextWindow:200000,maxTokens:8192,thinkingLevelMap:{off:null,minimal:null,low:'low',medium:'medium',high:'high',xhigh:null,max:null}};
atomicJson(join(config.agentDir,'models.json'),{providers:Object.fromEntries(Object.entries(routes).map(([provider,api])=>[provider,{api,baseUrl:`http://127.0.0.1:${port}/${provider}${['google-generative-ai','anthropic-messages'].includes(api)?'':'/v1'}`,apiKey:'only-local-fixture-'+provider,models:[{...profile,id:'same-name'},{...profile,id:'other-model'}]}]))});
const path=join(dir,'sessions','fixture.jsonl');let rpc:PiRpc|undefined;
const pass=(s:string)=>{checks.push(s);console.log('PASS',s);};
const connect=(provider='alpha',model='same-name')=>{rpc=new PiRpc(config,join(dir,'daily'),path,provider,model,'low');rpc.on('event',e=>events.push(e));return rpc;};
function settled(){const r=rpc!;return new Promise<any[]>((resolve,reject)=>{const local:any[]=[];const listener=(e:any)=>{local.push(e);if(e.type==='agent_settled'){clearTimeout(timer);r.off('event',listener);resolve(local);}};const timer=setTimeout(()=>{r.off('event',listener);reject(Error('native did not settle; '+r.stderr));},20000);r.on('event',listener);});}
async function prompt(message:string){const done=settled();await rpc!.request('prompt',{message});return done;}
const originals=new Map<string,string>();
const history=()=>readFileSync(path,'utf8').split('\n').filter(Boolean).map(s=>({raw:s,entry:JSON.parse(s)}));
try{
 await connect().request('get_state');const initial=await prompt('SYNTH_EXEC_ONCE. Work only in the isolated fixture directory.');
 assert.equal(readFileSync(counter,'utf8'),'executed-once\n');assert.equal(initial.filter(e=>e.type==='tool_execution_start').length,1);
 for(const {raw,entry} of history())if(entry.type==='message')originals.set(entry.id,raw);
 pass('original Pi performs exactly one owned tool and persists its real result');
 const plan=[['alpha','same-name'],['beta','same-name'],['beta','other-model'],['response','same-name'],['anthropic','same-name'],['google','same-name'],['alpha','same-name']];
 for(const [provider,model] of plan){
  const before=observed.length;await rpc!.request('set_model',{provider,modelId:model});assert.equal(observed.length,before,'selection must not call a model');
  const received=await prompt('Continue using VERIFIED_TOOL_EVIDENCE and the original requirement. Do not redo the old tool.');
  const last=received.filter(e=>e.type==='message_end'&&e.message?.role==='assistant').at(-1)?.message;
  assert.equal(last?.stopReason,'stop',JSON.stringify({provider,model,reason:last?.stopReason,error:last?.errorMessage}));
  assert.equal(received.filter(e=>e.type==='tool_execution_start').length,0);assert.equal(observed.length,before+1);
  const request=observed.at(-1),wire=JSON.stringify(request.body);
  assert.equal(request.provider,provider);if(provider==='alpha')assert.ok(wire.includes('PRIVATE_alpha_same-name_'),'same-model thinking must stay on its native channel');assert.ok(wire.includes('VERIFIED_TOOL_EVIDENCE'));assert.ok(wire.includes('SYNTH_EXEC_ONCE'));
  for(const foreign of Object.keys(routes))if(foreign!==provider)assert.equal(wire.includes('PRIVATE_'+foreign+'_'),false,provider+' got foreign thinking '+foreign);
  if(provider==='beta'&&model==='other-model')assert.equal(wire.includes('PRIVATE_beta_same-name_'),false);
  assert.equal(readFileSync(counter,'utf8'),'executed-once\n');
  for(const {raw,entry} of history())if(originals.has(entry.id))assert.equal(raw,originals.get(entry.id),'original native record changed');
  pass(provider+'/'+model+' continues with task/tool evidence and without foreign thinking or tool replay');
 }
 mode='error';const n=observed.length;const failure=await prompt('Synthetic failure, no tools.');assert.equal(observed.length,n+1);assert.ok(failure.some(e=>e.type==='message_end'&&e.message?.stopReason==='error'));
 mode='hang';const done=settled();await rpc!.request('prompt',{message:'Synthetic cancellable request.'});await new Promise(r=>setTimeout(r,250));await rpc!.request('abort');await done;const requestsAtStop=observed.length;
 await rpc!.close();await connect('alpha').request('get_state');assert.equal(observed.length,requestsAtStop);mode='normal';await prompt('Continue after cancellation from saved evidence only.');assert.equal(readFileSync(counter,'utf8'),'executed-once\n');pass('failure, cancellation and worker reload preserve history without automatic task replay');
 assert.ok(events.some(e=>e.type==='pa_context_prepared'&&e.removedThinking>0));assert.ok(events.some(e=>e.type==='pa_provider_request'&&e.state==='responded'&&e.status===200));pass('native context and actual response evidence reaches the host without prompt/header logging');
 const evidence=join(config.root,'docs/evidence/model-continuity-20260929');mkdirSync(evidence,{recursive:true});writeFileSync(join(evidence,'native.json'),JSON.stringify({status:'passed',checks,requests:observed.map(({body,...r})=>r),originalToolExecutions:1,scope:'Original pinned CLI 0.86.1 + isolated real tool + deterministic localhost protocol fixtures; no user tasks or production model calls'},null,2)+'\n');
}finally{await rpc?.close();upstream.closeAllConnections();await new Promise<void>(r=>upstream.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
