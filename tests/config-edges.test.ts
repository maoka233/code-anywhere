import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {fixture,until} from './helpers.js';
import {atomicJson,readJson} from '../server/config.js';
import {LiveSync,type EventStream} from '../web/live-sync.js';
const body={name:'one',api:'openai-completions',baseUrl:'https://fixture.invalid/v1',apiKey:'dummy-only',models:[{id:'a',reasoning:false}]};
test('new-provider name collisions cannot overwrite an existing provider',async()=>{
 const f=await fixture();try{
  assert.equal((await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:body})).statusCode,200);
  const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...body,apiKey:'other-dummy',createOnly:true}});assert.equal(r.statusCode,409);
  assert.equal(readJson<any>(join(f.config.agentDir,'models.json'),{}).providers.one.apiKey,'dummy-only');
 }finally{await f.close();}
});
test('explicit inherit clears a model API override without deleting other native metadata',async()=>{
 const f=await fixture();try{const p=join(f.config.agentDir,'models.json');atomicJson(p,{providers:{one:{...body,models:[{id:'a',api:'openai-responses',maxTokens:128,reasoning:false}]}}});const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:{...body,models:[{id:'a',api:null,reasoning:false}]}});assert.equal(r.statusCode,200,r.body);const m=readJson<any>(p,{}).providers.one.models[0];assert.equal(m.api,undefined);assert.equal(m.maxTokens,128);}finally{await f.close();}
});
test('configuration cannot interrupt an active task',async()=>{
 const f=await fixture();try{const s=await f.session();await f.manager.command(s.id,{operation_id:'config-active-test',type:'prompt',message:'test'});await until(()=>f.instances.some(r=>r.calls.some(c=>c.type==='prompt')));const r=await f.app.inject({method:'POST',url:'/api/config/provider',headers:f.headers,payload:body});assert.equal(r.statusCode,409);assert.equal(f.instances[0].alive,true);assert.equal(f.instances[0].calls.filter(c=>c.type==='abort').length,0);}finally{await f.close();}
});
test('reset while snapshot is in flight requests a fresh snapshot after old response completes',async()=>{
 let reset:(e:any)=>void=()=>{},resolveOld:()=>void=()=>{},syncs=0;
 const stream:EventStream={onopen:null,onerror:null,close(){},addEventListener(name,handler){if(name==='reset')reset=handler;}};
 const live=new LiveSync({createStream:()=>stream,sync:async()=>{syncs++;if(syncs===1)await new Promise<void>(r=>resolveOld=r);},state:()=>{},update:()=>{},reset:()=>{},retryMs:1000});
 try{live.start();stream.onopen?.();reset({});assert.equal(syncs,1);resolveOld();await delay(10);assert.equal(syncs,2);}finally{live.stop();}
});
