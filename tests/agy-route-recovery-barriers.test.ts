import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig} from '../server/config.js';
import {Store} from '../server/store.js';
import {AgyAccounts} from '../server/agy-accounts.js';
import {AgyRouteArchives} from '../server/agy-route-archive.js';
import {AgyNativeOwners} from '../server/agy-native-owners.js';
import {nativeUndoFixture} from './agy-native-undo-helper.js';

function pendingArchive(store:Store,root:string,nativeIds:string[],account=randomUUID(),sourceAccount:string|null=randomUUID(),state='prepared'){
 const id=randomUUID(),createdAt=Date.now();
 // Simulate a durable intent found after host loss. No native files or process
 // are created by these boundary tests; archive recovery is tested separately.
 store.exec('INSERT INTO agy_native_route_archives VALUES(?,?,?,?,?,?)',id,root,account,state,createdAt,JSON.stringify({id,root,nativeIds,account,sourceAccount,entries:[],mounts:[],createdAt}));
 return id;
}

test('pending route archives preserve source and target accounts while unrelated and resolved accounts remain removable',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-route-accounts-')),config=loadConfig({dataDir:dir}),store=new Store(dir);
 const accounts=new AgyAccounts(config,store,async()=>({stdout:'',stderr:'fixture query not needed',code:1}));
 new AgyRouteArchives(config,store);const owners=new AgyNativeOwners(store);
 const add=()=>{const id=randomUUID();store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,'fixture',null,null,1,100,'ready','{}',Date.now());const marker=join(accounts.home(id),'preserve.txt');writeFileSync(marker,'ORIGINAL');return {id,marker};};
 try{
  for(const [state,resolved] of [['prepared','rolled-back'],['recovery-required','committed']]){
   const source=add(),target=add(),childOwner=add(),unrelated=add(),root=randomUUID(),child=randomUUID();owners.record(child,childOwner.id);
   const archive=pendingArchive(store,root,[root,child],target.id,source.id,state);
   for(const a of [source,target,childOwner]){
    assert.throws(()=>accounts.remove(a.id),/原生历史归档/);
    assert.equal(readFileSync(a.marker,'utf8'),'ORIGINAL');
    assert.equal(accounts.get(a.id).id,a.id);
   }
   assert.deepEqual(accounts.remove(unrelated.id),{removed:true});
   assert.equal(existsSync(unrelated.marker),false);
   store.exec('UPDATE agy_native_route_archives SET state=? WHERE id=?',resolved,archive);
   for(const a of [source,target,childOwner])assert.deepEqual(accounts.remove(a.id),{removed:true});
  }
 }finally{await accounts.close();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('persisted route recovery blocks root and child aliases after undo reconstruction without blocking another native session in the workspace',async()=>{
 const f=await nativeUndoFixture();
 try{
  const child=f.addSubagent(),alias=f.agyChats.create({id:randomUUID(),workspace_id:f.session.workspace_id,title:'child alias'});
  f.store.exec('UPDATE agy_chats SET native_id=? WHERE id=?',child,alias.id);
  const archive=pendingArchive(f.store,f.source,[f.source,child]);
  const record=JSON.parse(f.store.one<{data:string}>('SELECT data FROM agy_native_route_archives WHERE id=?',archive)!.data);
  f.store.exec('UPDATE agy_native_route_archives SET data=? WHERE id=?',JSON.stringify({...record,unconfirmedController:{nativeId:f.source,reason:'fixture controller exit unconfirmed'}}),archive);
  for(const state of ['prepared','recovery-required']){
   f.store.exec('UPDATE agy_native_route_archives SET state=? WHERE id=?',state,archive);
   const undo=f.reopen(),opens=f.native.opens;
   for(const id of [f.session.id,alias.id]){
    assert.throws(()=>undo.assertMutable(id),/归档恢复待核对/);
    await assert.rejects(undo.points(id),/归档恢复待核对/);
    await assert.rejects(f.agyChats.send(id,{operation_id:randomUUID(),message:'blocked fixture input'}),/归档恢复未确认/);
   }
   await assert.rejects(f.preview(),/归档恢复待核对/);
   assert.equal(f.native.opens,opens);
   assert.deepEqual(f.stats(),{mutations:0,restores:0,captures:0});
  }
  const independent=f.agyChats.create({id:randomUUID(),workspace_id:f.session.workspace_id,title:'independent'});
  assert.doesNotThrow(()=>f.agyChats.nativeUndo.assertMutable(independent.id));
  await f.agyChats.send(independent.id,{operation_id:randomUUID(),message:'independent fixture input'});
  assert.equal(f.drivers.at(-1)!.sent.length,1);
  f.drivers.at(-1)!.result();
  f.store.exec("UPDATE agy_native_route_archives SET state='rolled-back' WHERE id=?",archive);
  assert.doesNotThrow(()=>f.agyChats.nativeUndo.assertMutable(f.session.id));
  assert.doesNotThrow(()=>f.agyChats.nativeUndo.assertMutable(alias.id));
 }finally{await f.cleanup();}
});

test('native undo never opens a child graph member with unresolved route recovery',async()=>{
 const f=await nativeUndoFixture();
 try{
  const child=f.addSubagent();pendingArchive(f.store,child,[child]);
  const opened:string[]=[],native=f.agyChats.history.native;
  f.agyChats.history.native=async ctx=>{opened.push(ctx.nativeId);return native(ctx);};
  await assert.rejects(f.preview(),/归档恢复待核对/);
  assert.equal(opened.includes(child),false);
  assert.deepEqual(f.stats(),{mutations:0,restores:0,captures:0});
 }finally{await f.cleanup();}
});

test('restoring an old backup cannot bypass pending recovery on its graph after the session changed native head',async()=>{
 const f=await nativeUndoFixture();
 try{
  const p=await f.preview(),receipt=await f.agyChats.nativeUndo.rewind(f.session.id,f.body(p));
  const next=randomUUID();f.native.seed(next,f.native.values.get(f.source)!.steps);
  f.store.exec('UPDATE agy_chats SET native_id=? WHERE id=?',next,f.session.id);
  pendingArchive(f.store,f.source,[f.source]);
  const before=f.stats();
  assert.doesNotThrow(()=>f.agyChats.nativeUndo.assertMutable(f.session.id));
  await assert.rejects(f.agyChats.nativeUndo.previewRestore(f.session.id,receipt.backupId,'conversation'),/归档恢复待核对/);
  await assert.rejects(f.agyChats.nativeUndo.restore(f.session.id,{operation_id:randomUUID(),contract:'native-direct-v1',backup_id:receipt.backupId,expected_revision:'unused fixture revision',mode:'conversation'}),/归档恢复待核对/);
  assert.deepEqual(f.stats(),before);
  assert.equal(f.agyChats.row(f.session.id).native_id,next);
 }finally{await f.cleanup();}
});

test('no-prompt route preparation recovers persisted pending archives before admission and never replays an input',async()=>{
 const f=await nativeUndoFixture();
 try{
  const archive=pendingArchive(f.store,f.source,[f.source],randomUUID(),randomUUID(),'recovery-required');
  Object.assign(f.agyChats.sharedHistory,{archives:new AgyRouteArchives(f.config,f.store)});
  f.reopen();
  const before=f.drivers.reduce((n,d)=>n+d.sent.length,0),body={operation_id:randomUUID(),revision:f.agyChats.row(f.session.id).revision};
  const result=await f.agyChats.prepareRoute(f.session.id,body);
  assert.equal(result.prepared,true);assert.equal(result.taskSubmitted,false);
  assert.equal(f.store.one<{state:string}>('SELECT state FROM agy_native_route_archives WHERE id=?',archive)!.state,'rolled-back');
  assert.equal(f.agyChats.row(f.session.id).native_id,f.source);
  const workers=f.drivers.length;
  assert.deepEqual(await f.agyChats.prepareRoute(f.session.id,body),{...result,duplicate:true});
  assert.equal(f.drivers.length,workers);
  assert.equal(f.drivers.reduce((n,d)=>n+d.sent.length,0),before);
  assert.equal(f.agyChats.snapshot(f.session.id).messages.length,f.original.messages.length);
  assert.doesNotThrow(()=>f.agyChats.nativeUndo.assertMutable(f.session.id));
 }finally{await f.cleanup();}
});
