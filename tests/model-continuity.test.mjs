import test from 'node:test';
import assert from 'node:assert/strict';
import register,{prepareContinuity,sameModel} from '../scripts/pi-model-continuity.mjs';
import {transformMessages} from '../node_modules/@earendil-works/pi-ai/dist/api/transform-messages.js';
const models=['openai-completions','openai-responses','anthropic-messages','google-generative-ai'].map((api,i)=>({provider:'p'+i,id:'same-name',api,input:['text','image']}));
const source={role:'assistant',provider:'p0',model:'same-name',api:'openai-completions',stopReason:'toolUse',content:[{type:'thinking',thinking:'PRIVATE_OLD_PLAN',thinkingSignature:'signed-old'},{type:'text',text:'Verified result, preserve exactly. I should check these findings.'},{type:'toolCall',id:'t-one',name:'write',arguments:{path:'fixture.txt',content:'done'}}]};
const history=[{role:'system',content:'Keep requirements',toolsAdded:[{name:'write'}]},{role:'user',content:[{type:'text',text:'Keep user request'},{type:'image',mimeType:'image/png',data:'synthetic'}]},source,{role:'toolResult',toolCallId:'t-one',toolName:'write',content:[{type:'text',text:'Executed once'}],isError:false},{role:'user',content:'Continue'}];
function freeze(x){if(x&&typeof x==='object'){Object.freeze(x);for(const v of Object.values(x))freeze(v);}return x;}
for(const model of models)test('request projection preserves task/tool evidence for '+model.api,()=>{
 const original=freeze(structuredClone(history)),before=JSON.stringify(original);const projected=prepareContinuity(original,model);
 const output=transformMessages(projected.messages,model,x=>x);
 assert.equal(JSON.stringify(original),before);assert.equal(projected.removedThinking,model.provider==='p0'?0:1);
 assert.ok(output.some(m=>m.role==='toolResult'&&m.content[0].text==='Executed once'&&m.toolCallId==='t-one'));
 assert.ok(output.some(m=>m.role==='assistant'&&m.content.some(b=>b.type==='toolCall'&&b.id==='t-one')));
 assert.ok(JSON.stringify(output).includes('Verified result, preserve exactly. I should check these findings.'));
 assert.equal(JSON.stringify(output).includes('PRIVATE_OLD_PLAN'),model.provider==='p0');
});
test('same protocol different provider or model counts as foreign; all three identity fields are exact',()=>{
 for(const target of [{...models[0],provider:'p-new'},{...models[0],id:'other'},{...models[0],api:'openai-responses'}]){
  assert.equal(sameModel(source,target),false);assert.equal(prepareContinuity(history,target).removedThinking,1);
 }
 assert.equal(sameModel(source,models[0]),true);
});
test('A → B → A derives from original history, keeping same-model signatures after return',()=>{
 const original=structuredClone(history);const b=prepareContinuity(original,models[1]);assert.equal(JSON.stringify(b.messages).includes('signed-old'),false);
 const a=prepareContinuity(original,models[0]);assert.strictEqual(a.messages,original);assert.equal(a.messages[2].content[0].thinkingSignature,'signed-old');
});
test('foreign thinking-only, redacted and unsigned legacy blocks do not become blank assistant turns',()=>{
 const rows=[{...source,content:[{type:'thinking',thinking:'old',redacted:true,data:'opaque'}]},{role:'assistant',content:[{type:'thinking',thinking:'legacy'}]},...history];
 const p=prepareContinuity(rows,models[1]);assert.equal(p.removedThinking,3);assert.equal(p.messages.length,history.length);
 assert.ok(!JSON.stringify(p.messages).includes('PRIVATE_OLD_PLAN'));
});
test('same-model encrypted thinking and Responses text phase signatures are preserved',()=>{
 const m={...models[1]};const row={...source,provider:m.provider,api:m.api,content:[{type:'thinking',thinking:'',redacted:true,thinkingSignature:'encrypted'},{type:'text',text:'Result',textSignature:'{"v":1,"phase":"final_answer","id":"msg_1"}'}]};
 assert.strictEqual(prepareContinuity([row],m).messages[0],row);
});
test('unknown block kinds and user/tool text are not heuristically classified or discarded',()=>{
 const row={...source,content:[{type:'text',text:'I am thinking through these results.'},{type:'image',data:'fixture'},{type:'future-block',value:123}]};
 const p=prepareContinuity([row,...history.filter(x=>x.role!=='assistant')],models[1]);assert.strictEqual(p.messages[0],row);
});
test('aborted tool calls remain subject to native normalization without synthesized re-execution',()=>{
 const aborted={...source,stopReason:'aborted'},input=[aborted,{role:'user',content:'Continue from known state'}];
 const out=transformMessages(prepareContinuity(input,models[1]).messages,models[1],id=>id);
 assert.equal(out.some(m=>m.role==='assistant'),false);assert.equal(out.at(-1).content,'Continue from known state');
});
test('context hook reevaluates the current route each turn; emits counts only',()=>{
 const handlers=new Map();register({on:(k,f)=>handlers.set(k,f)});const observations=[];const ctx={mode:'rpc',model:models[1],ui:{setStatus:(k,s)=>observations.push([k,JSON.parse(s)])}};
 const result=handlers.get('context')({messages:history},ctx);assert.equal(result.messages[2].content.some(b=>b.type==='thinking'),false);
 ctx.model=models[0];assert.strictEqual(handlers.get('context')({messages:history},ctx).messages,history);
 handlers.get('before_provider_request')({payload:{api_key:'secret-test',messages:history}},ctx);
 handlers.get('after_provider_response')({status:200,headers:{authorization:'secret-test'}},ctx);
 assert.equal(observations.length,3);assert.equal(JSON.stringify(observations).includes('PRIVATE_OLD_PLAN'),false);assert.equal(JSON.stringify(observations).includes('secret-test'),false);
});
test('absent model metadata causes no destructive guessed rewrite',()=>{
 assert.strictEqual(prepareContinuity(history,undefined).messages,history);
 assert.strictEqual(prepareContinuity(history,{}).messages,history);
});
