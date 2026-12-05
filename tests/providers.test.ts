import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {fixture,until} from './helpers.js';
import {atomicJson,readJson} from '../server/config.js';
import {declaredLevels,modelKey,thinkingDescription} from '../shared/model-settings.js';
const provider=(name='one')=>({name,baseUrl:'https://example.test/v1',api:'openai-completions',apiKey:'fixture-only-key',models:[{id:'grok-4.6',reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:null},defaultThinking:'low'}],defaultModel:'grok-4.6'});
test('provider add does not replace other providers or implicitly change the default',async()=>{
 const f=await fixture();try{let r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:provider()});assert.equal(r.statusCode,200,r.body);assert.equal(f.config.defaultProvider,'fixture');r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:provider('two')});assert.equal(r.statusCode,200,r.body);const c=(await f.app.inject({url:'/api/config',headers:f.headers})).json();assert.deepEqual(c.providers.map((p:any)=>p.name),['one','two']);assert.equal(c.defaultProvider,'fixture');assert.ok(!JSON.stringify(c).includes('fixture-only-key'));}finally{await f.close();}
});
test('per-model edits preserve secret, custom headers, compatibility and native token metadata',async()=>{
 const f=await fixture();try{
  const path=join(f.config.agentDir,'models.json');atomicJson(path,{providers:{one:{baseUrl:'https://example.test/v1',api:'openai-completions',apiKey:'keep-secret',headers:{'x-fixture':'hidden'},compat:{supportsStore:false},models:[{id:'grok-4.6',reasoning:false,maxTokens:40000,input:['text','image'],compat:{supportsDeveloperRole:false},cost:{input:1}}]},other:{apiKey:'other-secret',models:[{id:'other'}]}}});
  const b=provider();delete (b as any).apiKey;const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:b});assert.equal(r.statusCode,200,r.body);
  const data=readJson<any>(path,{});assert.equal(data.providers.one.apiKey,'keep-secret');assert.equal(data.providers.one.headers['x-fixture'],'hidden');assert.equal(data.providers.other.apiKey,'other-secret');assert.equal(data.providers.one.models[0].maxTokens,40000);assert.equal(data.providers.one.models[0].compat.supportsDeveloperRole,false);assert.deepEqual(data.providers.one.models[0].input,['text','image']);assert.equal(data.providers.one.models[0].defaultThinking,undefined);assert.equal(f.config.modelDefaults?.[modelKey('one','grok-4.6')],'low');
 }finally{await f.close();}
});
test('explicit default and individual capabilities are persisted without rewriting existing sessions',async()=>{
 const f=await fixture();try{const s=await f.session();const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...provider(),makeDefault:true}});assert.equal(r.statusCode,200,r.body);assert.equal(f.config.defaultProvider,'one');assert.equal(f.config.defaultThinking,'low');assert.equal(f.store.session(s.id)?.provider,'fixture');const newSession=await f.session();assert.equal(newSession.thinking,'low');assert.equal(newSession.provider,'one');}finally{await f.close();}
});
test('concurrent stale edits are rejected without overwriting newer provider data',async()=>{
 const f=await fixture();try{const before=(await f.app.inject({url:'/api/config',headers:f.headers})).json();assert.equal((await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...provider(),expectedRevision:before.revision}})).statusCode,200);const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...provider('other'),expectedRevision:before.revision}});assert.equal(r.statusCode,409);assert.equal((await f.app.inject({url:'/api/config',headers:f.headers})).json().providers.length,1);}finally{await f.close();}
});
test('invalid model lists and unsupported default reasoning cause no partial writes',async()=>{
 const f=await fixture();try{const p=provider();for(const patch of [{models:[p.models[0],p.models[0]]},{models:[{...p.models[0],defaultThinking:'off'}]}]){const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...p,...patch}});assert.equal(r.statusCode,400,r.body);}assert.equal((await f.app.inject({url:'/api/config',headers:f.headers})).json().providers.length,0);}finally{await f.close();}
});
test('default or session-referenced models and providers can be removed; defaults advance and sessions retain history until explicitly switched',async()=>{
 const f=await fixture();try{
  await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...provider('one'),models:[{id:'grok-4.6',reasoning:true,thinkingLevelMap:{off:null,minimal:null,low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:null},defaultThinking:'low'},{id:'backup-model',reasoning:false,defaultThinking:'off'}],defaultModel:'grok-4.6',makeDefault:true}});
  const s=await f.session();assert.equal(s.provider,'one');assert.equal(s.model,'grok-4.6');
  await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:provider('two')});
  // Removing the default/referenced model inside 'one' succeeds, advances defaultModel to 'backup-model', and preserves s's recorded route.
  const shrink=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...provider('one'),models:[{id:'backup-model',reasoning:false,defaultThinking:'off'}],defaultModel:'grok-4.6'}});
  assert.equal(shrink.statusCode,200,shrink.body);
  assert.equal(f.config.defaultProvider,'one');assert.equal(f.config.defaultModel,'backup-model');
  assert.equal(f.store.session(s.id)?.provider,'one');assert.equal(f.store.session(s.id)?.model,'grok-4.6');
  // Session metadata still loads remaining catalog without spawning a broken worker or rewriting the session.
  const metaAfterModelDelete=(await f.app.inject({url:`/api/sessions/${s.id}/models`,headers:f.headers})).json();
  assert.deepEqual(metaAfterModelDelete.current,{provider:'one',model:'grok-4.6',thinking:'low'});
  assert.ok(metaAfterModelDelete.models.some((m:any)=>m.provider==='one'&&m.id==='backup-model'));
  assert.ok(!metaAfterModelDelete.models.some((m:any)=>m.provider==='one'&&m.id==='grok-4.6'));
  // Sending before choosing a valid replacement is cleanly blocked without queueing a run.
  const blockedSend=await f.app.inject({method:'POST',url:`/api/sessions/${s.id}/commands`,headers:f.headers,payload:{operation_id:'blocked-deleted-model-op',type:'prompt',message:'hello'}});
  assert.equal(blockedSend.statusCode,409);assert.equal(f.store.runs(s.id).length,0);
  // Deleting the entire default/referenced provider 'one' succeeds and advances defaultProvider to 'two'.
  const removeOne=await f.app.inject({method:'DELETE',url:'/api/config/providers/one',headers:f.headers});
  assert.equal(removeOne.statusCode,200,removeOne.body);
  assert.equal(f.config.defaultProvider,'two');assert.equal(f.config.defaultModel,'grok-4.6');
  assert.equal(f.store.session(s.id)?.provider,'one');assert.equal(f.store.session(s.id)?.model,'grok-4.6');
  // Switching the session from its deleted route to an available route succeeds cleanly.
  const switched=await f.app.inject({method:'POST',url:`/api/sessions/${s.id}/model`,headers:f.headers,payload:{provider:'two',model:'grok-4.6',expected:{provider:'one',model:'grok-4.6'}}});
  assert.equal(switched.statusCode,200,switched.body);
  assert.equal(f.store.session(s.id)?.provider,'two');assert.equal(f.store.session(s.id)?.model,'grok-4.6');
  // Deleting the last remaining provider clears defaultProvider/defaultModel cleanly.
  const removeTwo=await f.app.inject({method:'DELETE',url:'/api/config/providers/two',headers:f.headers});
  assert.equal(removeTwo.statusCode,200,removeTwo.body);
  assert.equal(f.config.defaultProvider,'');assert.equal(f.config.defaultModel,'');
 }finally{await f.close();}
});
test('execution defaults use native one retry and zero nested SDK retries, preserving unrelated settings',async()=>{
 const f=await fixture();try{const path=join(f.config.agentDir,'settings.json');const initial=readJson<any>(path,{});assert.equal(initial.retry.maxRetries,1);assert.equal(initial.retry.provider.maxRetries,0);atomicJson(path,{...initial,customFixture:{keep:true}});const r=await f.app.inject({method:'POST',url:'/api/config/execution',headers:f.headers,payload:{maxRetries:0,requestTimeoutMs:300000,idleTimeoutMs:180000}});assert.equal(r.statusCode,200,r.body);const next=readJson<any>(path,{});assert.equal(next.retry.enabled,false);assert.equal(next.retry.provider.timeoutMs,300000);assert.deepEqual(next.customFixture,{keep:true});}finally{await f.close();}
});
test('model switching remembers independent thinking selections and rejects unsupported strength',async()=>{
 const f=await fixture();try{const s=await f.session();await f.manager.setModel(s.id,'fixture','a','high');await f.manager.setModel(s.id,'fixture','b','low');await f.manager.setModel(s.id,'fixture','a');assert.equal(f.store.session(s.id)?.thinking,'high');await assert.rejects(()=>f.manager.setModel(s.id,'fixture','b','max'));assert.equal(f.store.session(s.id)?.model,'a');assert.equal(f.store.session(s.id)?.thinking,'high');}finally{await f.close();}
});
test('metadata suggests pinned Grok capabilities and hides unsupported off/minimal/max',async()=>{
 const f=await fixture();try{const r=await f.app.inject({url:'/api/config/model-profile?model=grok-4.6',headers:f.headers});assert.equal(r.statusCode,200,r.body);const m=r.json().suggested;assert.ok(m);assert.deepEqual(declaredLevels(m),['low','medium','high','xhigh']);assert.match(thinkingDescription(false,['off'],'off'),/上游/);}finally{await f.close();}
});
