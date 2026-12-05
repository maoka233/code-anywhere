import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';
import {fixture} from './helpers.js';import {atomicJson,readJson} from '../server/config.js';
import {publicCompat,reasoningParameterEnabled} from '../shared/model-settings.js';
const body={name:'sub',api:'openai-completions',baseUrl:'https://example.test/v1',models:[{id:'grok-4.6',reasoning:true,compat:{supportsReasoningEffort:true,sendSessionAffinityHeaders:true,sessionAffinityFormat:'openai'}}]};
test('explicitly repairing request flags preserves unrelated native compatibility and keys',async()=>{
 const f=await fixture();try{const path=join(f.config.agentDir,'models.json');atomicJson(path,{providers:{sub:{api:'openai-completions',baseUrl:body.baseUrl,apiKey:'fixture-secret',compat:{supportsReasoningEffort:false},models:[{id:'grok-4.6',reasoning:false,compat:{supportsReasoningEffort:false,supportsStore:false,supportsDeveloperRole:false},contextWindow:160000}]}}});
 const before=(await f.app.inject({url:'/api/config',headers:f.headers})).json();assert.equal(before.providers[0].models[0].compat.supportsReasoningEffort,false);
 const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:body});assert.equal(r.statusCode,200,r.body);
 const m=readJson<any>(path,{}).providers.sub.models[0];assert.equal(m.compat.supportsReasoningEffort,true);assert.equal(m.compat.sendSessionAffinityHeaders,true);assert.equal(m.compat.supportsStore,false);assert.equal(m.compat.supportsDeveloperRole,false);assert.equal(m.contextWindow,160000);assert.equal(readJson<any>(path,{}).providers.sub.apiKey,'fixture-secret');
 assert.equal(r.json().config.providers[0].models[0].compat.supportsReasoningEffort,true);assert.ok(!JSON.stringify(r.json()).includes('fixture-secret'));
 }finally{await f.close();}
});
test('only safe compatibility fields appear in settings and unsupported keys are rejected',async()=>{
 assert.deepEqual(publicCompat({supportsReasoningEffort:false,headers:{Authorization:'not-to-leak'},apiKey:'not-to-leak',thinkingFormat:'secret',sessionAffinityFormat:'openai'}),{supportsReasoningEffort:false,sessionAffinityFormat:'openai'});
 const f=await fixture();try{const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...body,apiKey:'fixture',models:[{id:'m',compat:{headers:{Authorization:'test'}}}]}});assert.equal(r.statusCode,400);}finally{await f.close();}
});
test('disabled OpenAI effort is distinguished from Responses and alternate reasoning formats',()=>{
 assert.equal(reasoningParameterEnabled({api:'openai-completions',compat:{supportsReasoningEffort:false}}),false);
 assert.equal(reasoningParameterEnabled({api:'openai-responses',compat:{supportsReasoningEffort:false}}),true);
 assert.equal(reasoningParameterEnabled({api:'openai-completions',compat:{supportsReasoningEffort:false,thinkingFormat:'qwen'}}),true);
});
test('known model suggestion repairs legacy false effort flag explicitly',async()=>{
 const f=await fixture();try{const r=await f.app.inject({url:'/api/config/model-profile?model=grok-4.6',headers:f.headers});assert.equal(r.json().suggested.compat.supportsReasoningEffort,true);}finally{await f.close();}
});
test('runtime refuses a misleading thinking selection when native transport disables effort',async()=>{
 const f=await fixture();try{const s=await f.session();const runtime=await f.manager.ensure(s.id);const request=runtime.rpc.request.bind(runtime.rpc);runtime.rpc.request=async(type,args)=>{const value=await request(type,args);if(type==='get_state')return {...value,model:{...value.model,api:'openai-completions',compat:{supportsReasoningEffort:false}}};return value;};await assert.rejects(()=>f.manager.setModel(s.id,'fixture','fixture-model','high'),/禁止发送推理参数/);assert.equal(f.store.session(s.id)?.thinking,'off');}finally{await f.close();}
});
