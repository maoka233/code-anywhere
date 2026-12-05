import test from 'node:test';import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';import{join,dirname}from'node:path';import{tmpdir}from'node:os';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {createApp} from '../server/app.js';import{newPairCode}from'../server/auth.js';import{until}from'./helpers.js';import type{RpcLike}from'../server/rpc.js';
import{nativeEntries,historyMessages,revisionTarget,activeBranch}from'../server/native-history.js';import{versionControls,moveNativeLeaf}from'../server/message-versions.js';
class TreeRpc extends EventEmitter implements RpcLike {
 alive=true;calls:{type:string;args:any}[]=[];messagesAtPrompt:any[]=[];native:SessionManager;hold=false;
 constructor(public path:string,public provider='fixture',public model='fixture-model',public thinking='off'){super();this.native=SessionManager.open(path,dirname(path));}
 async request(type:string,args:any={}){this.calls.push({type,args});if(type==='get_state')return{sessionFile:this.path,model:{provider:this.provider,id:this.model,input:['text','image']},thinkingLevel:this.thinking,isStreaming:false};
  if(type==='get_entries')return{entries:this.native.getEntries(),leafId:this.native.getLeafId()};
  if(type==='get_available_models')return{models:[{provider:this.provider,id:this.model,name:this.model,input:['text','image'],reasoning:true}]};
  if(type==='get_available_thinking_levels')return{levels:['off','low','high']};
  if(type==='set_model'){this.provider=args.provider;this.model=args.modelId;return{};}if(type==='set_thinking_level'){this.thinking=args.level;return{};}
  if(type==='prompt'){this.messagesAtPrompt=this.native.buildSessionContext().messages;this.emit('event',{type:'agent_start'});if(args.message!=='/pa-answer-only')this.message({role:'user',content:args.message,timestamp:Date.now()});if(!this.hold)setTimeout(()=>this.finish(),10);}
  if(type==='abort')this.finish('aborted');return{};
 }
 message(m:any){const id=this.native.appendMessage(m);this.emit('event',{type:'message_start',message:m});this.emit('event',{type:'message_end',message:m});return id;}
 finish(stopReason='stop'){if(!this.alive)return;this.message({role:'assistant',content:[{type:'text',text:'NEW ANSWER'}],stopReason,timestamp:Date.now()});this.emit('event',{type:'agent_end',messages:[],willRetry:false});this.emit('event',{type:'agent_settled'});}
 send(payload:any){this.calls.push({type:payload.type,args:payload});}
 async close(){if(this.alive){this.alive=false;this.emit('exit',new Error('Fixture closed'));}}
}
async function prepared(withTools=false){
 const dir=mkdtempSync(join(tmpdir(),'pa-inline-test-')),instances:TreeRpc[]=[];
 const ctx=await createApp({dataDir:dir,port:4337,defaultProvider:'fixture',defaultModel:'fixture-model',defaultThinking:'high'},(_c,_w,path,p,m,t)=>{const r=new TreeRpc(path,p,m,t);instances.push(r);return r;});await ctx.app.ready();
 const pair=newPairCode(ctx.store,ctx.config),p=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4337'},payload:{code:pair.code}}),headers={cookie:p.cookies[0].name+'='+p.cookies[0].value,origin:'http://127.0.0.1:4337'};
 const s=(await ctx.app.inject({method:'POST',url:'/api/sessions',headers,payload:{workspace_id:ctx.store.workspaces()[0].id,title:'Stable conversation'}})).json();
 const r=(await ctx.manager.ensure(s.id)).rpc as TreeRpc;
 const u1=r.message({role:'user',content:'first request',timestamp:1});
 if(withTools){r.message({role:'assistant',content:[{type:'toolCall',id:'tool-one',name:'write',arguments:{path:'already.txt',content:'written'}}],stopReason:'toolUse',timestamp:2});r.message({role:'toolResult',toolCallId:'tool-one',toolName:'write',content:[{type:'text',text:'EXISTING_TOOL_EVIDENCE: wrote already.txt'}],isError:false,timestamp:3});}
 const a1=r.message({role:'assistant',content:[{type:'text',text:'first answer'}],stopReason:'stop',timestamp:4});
 const u2=r.message({role:'user',content:'second request',timestamp:5});const a2=r.message({role:'assistant',content:[{type:'text',text:'second answer'}],stopReason:'stop',timestamp:6});
 const original=readFileSync(s.pi_path);
 const revise=(b:any)=>ctx.app.inject({method:'POST',url:`/api/sessions/${s.id}/revisions`,headers,payload:b});
 async function settled(){await until(()=>ctx.store.runs(s.id).some(r=>r.state==='completed')&&!ctx.manager.currentRun(s.id),5000);}
 async function select(version_id:string,op='version-switch-'+Math.random()){return ctx.app.inject({method:'POST',url:`/api/sessions/${s.id}/versions/select`,headers,payload:{operation_id:op,version_id,expected_leaf:versionControls(ctx.store,s.id,s.pi_path).leafId}});}
 return{...ctx,dir,s,r,u1,a1,u2,a2,original,instances,headers,revise,settled,select,async close(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}
test('edit keeps same logical and native session, append-only old history, version switch and deduplication',async()=>{const f=await prepared();try{
 const b={operation_id:'revision-edit-once',entry_id:f.u2,kind:'edit',message:'edited second',expected_leaf:f.a2};const out=await f.revise(b);assert.equal(out.statusCode,200,out.body);assert.equal(out.json().session.id,f.s.id);await f.settled();
 assert.equal(f.store.sessions().length,1);const s=f.store.session(f.s.id)!;assert.equal(s.pi_path,f.s.pi_path);assert.equal(s.title,f.s.title);assert.equal(s.created_at,f.s.created_at);assert.equal(s.thinking,'high');assert.ok(readFileSync(s.pi_path).subarray(0,f.original.length).equals(f.original));
 const text=JSON.stringify(historyMessages(nativeEntries(s.pi_path)));assert.match(text,/first answer/);assert.match(text,/edited second/);assert.doesNotMatch(text,/second answer|second request/);
 const replay=await f.revise(b);assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().run.id,out.json().run.id);assert.equal(f.instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='prompt').length,0),1);
 const controls=Object.values(versionControls(f.store,s.id,s.pi_path).controls);assert.equal(controls.length,1);assert.equal(controls[0].index,2);assert.equal(controls[0].total,2);
 const back=await f.select(controls[0].choices[0].id);assert.equal(back.statusCode,200,back.body);assert.match(JSON.stringify(historyMessages(nativeEntries(s.pi_path))),/second answer/);assert.doesNotMatch(JSON.stringify(historyMessages(nativeEntries(s.pi_path))),/edited second/);
 const forward=await f.select(controls[0].choices[1].id);assert.equal(forward.statusCode,200,forward.body);assert.match(JSON.stringify(historyMessages(nativeEntries(s.pi_path))),/edited second/);assert.equal(f.instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='prompt').length,0),1);
 }finally{await f.close();}});
test('answer-only regeneration retains actual tool evidence, excludes old answer and future, closes restricted worker',async()=>{const f=await prepared(true);try{
 const out=await f.revise({operation_id:'answer-only-once',entry_id:f.a1,kind:'regenerate',expected_leaf:f.a2});assert.equal(out.statusCode,200,out.body);assert.equal(out.json().execution,'answer');await f.settled();
 const worker=f.instances.find(r=>r.calls.some(c=>c.type==='prompt'))!;assert.deepEqual(worker.calls.filter(c=>c.type==='prompt').map(c=>c.args.message),['/pa-answer-only']);const context=JSON.stringify(worker.messagesAtPrompt);assert.match(context,/EXISTING_TOOL_EVIDENCE/);assert.doesNotMatch(context,/first answer|second request|second answer/);assert.equal(worker.alive,false);assert.equal(f.store.sessions().length,1);
 const control=Object.values(versionControls(f.store,f.s.id,f.s.pi_path).controls)[0];assert.equal(control.total,2);assert.equal(control.index,2);
 const back=await f.select(control.choices[0].id);assert.equal(back.statusCode,200,back.body);assert.match(JSON.stringify(historyMessages(nativeEntries(f.s.pi_path))),/second answer/);
 }finally{await f.close();}});
test('task replay and creating a separate conversation require explicit selections',async()=>{const f=await prepared();try{
 const out=await f.revise({operation_id:'explicit-new-task',entry_id:f.a1,kind:'regenerate',execution:'task',destination:'new'});assert.equal(out.statusCode,200,out.body);const child=out.json().session;assert.notEqual(child.id,f.s.id);assert.notEqual(child.pi_path,f.s.pi_path);assert.equal(f.store.sessions().length,2);assert.deepEqual(readFileSync(f.s.pi_path),f.original);
 await until(()=>f.instances.some(r=>r.calls.some(c=>c.type==='prompt'&&c.args.message==='first request')));assert.equal(f.store.lineage(child.id).parent?.id,f.s.id);
 }finally{await f.close();}});
test('stale, wrong role, foreign entry and archived requests do not modify native history',async()=>{const f=await prepared();try{
 for(const b of [{entry_id:'outside',kind:'edit',message:'bad'},{entry_id:f.a1,kind:'edit',message:'bad'},{entry_id:f.u1,kind:'regenerate'},{entry_id:f.u2,kind:'edit',message:'bad',expected_leaf:'old'}]){const out=await f.revise({operation_id:'reject-'+Math.random(),...b});assert.equal(out.statusCode,409,out.body);}
 f.store.exec('UPDATE sessions SET archived=1 WHERE id=?',f.s.id);assert.equal((await f.revise({operation_id:'reject-archived',entry_id:f.u1,kind:'edit',message:'no'})).statusCode,409);assert.deepEqual(readFileSync(f.s.pi_path),f.original);
 }finally{await f.close();}});
test('failed close leaves original untouched, records interruption, same operation is not replayed',async()=>{const f=await prepared();const close=f.r.close.bind(f.r);try{
 f.r.close=async()=>{};const b={operation_id:'uncertain-revision',entry_id:f.u1,kind:'edit',message:'test'};const first=await f.revise(b);assert.equal(first.statusCode,500,first.body);assert.equal((await f.revise(b)).statusCode,409);assert.deepEqual(readFileSync(f.s.pi_path),f.original);assert.equal(f.store.runs().length,0);
 }finally{await close();await f.close();}});
test('native leaf switch is durable across reopening without copying or deleting history',async()=>{const f=await prepared();try{
 const marker=moveNativeLeaf(f.s.pi_path,f.a1,'native-exact-anchor');const reopened=SessionManager.open(f.s.pi_path);assert.equal(reopened.getLeafId(),marker);assert.deepEqual(historyMessages(nativeEntries(f.s.pi_path)).map(m=>m.entryId),[f.u1,f.a1]);assert.ok(readFileSync(f.s.pi_path).subarray(0,f.original.length).equals(f.original));
 }finally{await f.close();}});
test('native history excludes abandoned path and rejects foreign revision targets',()=>{const entries=[{id:'u',parentId:null,type:'message',message:{role:'user',content:'ask'}},{id:'a',parentId:'u',type:'message',message:{role:'assistant',content:'old'}},{id:'b',parentId:'u',type:'message',message:{role:'assistant',content:'new'}}];assert.deepEqual(historyMessages(entries).map(m=>m.entryId),['u','b']);assert.throws(()=>revisionTarget(entries,'a','regenerate'));});
