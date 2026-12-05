import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {chooseProvider,availableProviders,providerModels,modelLabel} from '../shared/route-selection.js';
import {modelKey} from '../shared/model-settings.js';
import type {ModelChoice} from '../shared/types.js';
import {fixture,until,FakeRpc} from './helpers.js';
const m=(provider:string,id:string,name=id):ModelChoice=>({provider,id,name,reasoning:true,input:['text']});
const models=[m('A','same'),m('A','private'),m('B','same'),m('B','other'),m('C','unique')];
test('provider filter keeps same-ID models isolated and preserves full slash-containing identifiers',()=>{
 assert.deepEqual(availableProviders(models),['A','B','C']);assert.deepEqual(providerModels(models,'B').map(x=>x.id),['same','other']);
 assert.deepEqual(providerModels([m('B','vendor/model')],'B')[0].id,'vendor/model');
 assert.deepEqual(chooseProvider(models,{provider:'A',model:'same'},'B'),{kind:'switch',route:{provider:'B',model:'same'}});
});
test('absent same model requires explicit choice even if the provider has only one model',()=>{
 assert.deepEqual(chooseProvider(models,{provider:'A',model:'same'},'C'),{kind:'choose-model',provider:'C'});
 assert.deepEqual(chooseProvider(models,{provider:'A',model:'same'},'A'),{kind:'unchanged'});
 assert.deepEqual(chooseProvider(models,{provider:'A',model:'same'},'missing'),{kind:'unavailable'});
});
test('equal display names in one provider are disambiguated without changing their IDs',()=>{
 const choices=[m('A','one','Friendly'),m('A','two','Friendly')];assert.equal(modelLabel(choices[0],choices),'Friendly (one)');assert.equal(modelLabel(choices[1],choices),'Friendly (two)');
});
test('same-ID providers store separate strengths and never change other sessions or defaults',async()=>{
 const f=await fixture();try{const s=await f.session(),other=await f.session();const defaults=[f.config.defaultProvider,f.config.defaultModel];
 await f.manager.setModel(s.id,'A','same','high');await f.manager.setModel(s.id,'B','same','low');await f.manager.setModel(s.id,'A','same');assert.equal(f.store.session(s.id)?.thinking,'high');
 await f.manager.setModel(s.id,'B','same');assert.equal(f.store.session(s.id)?.thinking,'low');assert.equal(f.store.session(s.id)?.provider,'B');assert.deepEqual([f.config.defaultProvider,f.config.defaultModel],defaults);assert.equal(f.store.session(other.id)?.provider,'fixture');assert.equal(f.store.runs().length,0);
 }finally{await f.close();}
});
test('unsupported stored strength is skipped in favor of target supported default',async()=>{
 const f=await fixture();try{const s=await f.session();await f.manager.setModel(s.id,'A','same','high');const r=f.instances[0],request=r.request.bind(r);
 r.request=async(type,args={}):Promise<any>=>type==='get_available_thinking_levels'&&r.provider==='B'?{levels:['low']}:request(type,args);
 f.store.exec('INSERT INTO session_model_preferences VALUES(?,?,?,?)',s.id,'B','same','xhigh');f.config.modelDefaults={[modelKey('B','same')]:'low'};
 const result=await f.manager.setModel(s.id,'B','same');assert.equal(result.current.thinking,'low');assert.equal(f.store.session(s.id)?.thinking,'low');assert.deepEqual(result.levels,['low']);
 }finally{await f.close();}
});
test('stale cross-device route precondition rejects before any switch or prompt',async()=>{
 const f=await fixture();try{const s=await f.session();await f.manager.setModel(s.id,'A','same');const r=f.instances[0],before=r.calls.filter(x=>x.type==='set_model').length;
 const response=await f.app.inject({method:'POST',url:`/api/sessions/${s.id}/model`,headers:f.headers,payload:{provider:'B',model:'same',expected:{provider:'fixture',model:'old'}}});assert.equal(response.statusCode,409,response.body);assert.equal(r.calls.filter(x=>x.type==='set_model').length,before);assert.equal(r.calls.filter(x=>x.type==='prompt').length,0);assert.equal(f.store.session(s.id)?.provider,'A');
 }finally{await f.close();}
});
test('partial thinking-switch failure restores original native route, history and no tasks',async()=>{
 const f=await fixture();try{const s=await f.session();await f.manager.setModel(s.id,'A','same','high');const r=f.instances[0],request=r.request.bind(r);
 r.request=async(type,args={}):Promise<any>=>{if(type==='set_thinking_level'&&r.provider==='B')throw Error('Fixture strength failure');return request(type,args);};
 await assert.rejects(()=>f.manager.setModel(s.id,'B','same','low'),/Fixture strength failure/);assert.equal(r.provider,'A');assert.equal(r.thinking,'high');assert.equal(f.store.session(s.id)?.provider,'A');assert.equal(f.store.session(s.id)?.thinking,'high');assert.equal(f.store.runs().length,0);
 }finally{await f.close();}
});
test('metadata waits for native switch completion and never reports mixed provider/strength',async()=>{
 const f=await fixture();try{const s=await f.session();await f.manager.setModel(s.id,'A','same','high');const r=f.instances[0],request=r.request.bind(r);let release:()=>void=()=>{},started=false;
 r.request=async(type,args={}):Promise<any>=>{if(type==='set_thinking_level'&&r.provider==='B'){started=true;await new Promise<void>(resolve=>{release=resolve;});}return request(type,args);};
 const changing=f.manager.setModel(s.id,'B','same','low');await until(()=>started);let completed=false;const read=f.manager.metadata(s.id).then(v=>{completed=true;return v;});await delay(15);assert.equal(completed,false);release();await changing;const info=await read;assert.equal(info.current.provider,'B');assert.equal(info.current.thinking,'low');
 }finally{await f.close();}
});
test('archived and active sessions cannot switch provider through direct API',async()=>{
 const f=await fixture();try{const a=await f.session();f.store.exec('UPDATE sessions SET archived=1 WHERE id=?',a.id);await assert.rejects(()=>f.manager.setModel(a.id,'B','same'),/归档/);const s=await f.session();await f.manager.command(s.id,{operation_id:'route-active-fixture',type:'prompt',message:'pending'});await assert.rejects(()=>f.manager.setModel(s.id,'B','same'),/本轮/);assert.equal(f.store.session(s.id)?.provider,'fixture');
 }finally{await f.close();}
});
