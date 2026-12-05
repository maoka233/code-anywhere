import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {mkdirSync,writeFileSync,readFileSync,existsSync,lstatSync,realpathSync,symlinkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {routeFixture,waitFor} from './agy-route-helper.js';
import {nativeAgyFingerprint,type NativeAgyTrajectory,type NativeAgyHistoryFactory} from '../server/agy-native-history.js';
import {agyLegacyForkPrefix} from '../server/agy-history-prefix.js';
import {AgySharedHistory} from '../server/agy-shared-history.js';
import {AgyRouteArchives} from '../server/agy-route-archive.js';
const USER={type:'CORTEX_STEP_TYPE_USER_INPUT',status:'CORTEX_STEP_STATUS_DONE',userInput:{items:[{text:'keep this request'}]}};
const ANSWER={type:'CORTEX_STEP_TYPE_PLANNER_RESPONSE',status:'CORTEX_STEP_STATUS_DONE',plannerResponse:{response:'already completed'}};
async function fixture(){
 const f=await routeFixture(),child=randomUUID(),a=f.agyChats.accounts.home(f.a),b=f.agyChats.accounts.home(f.b);
 const file=(home:string,id:string)=>join(home,'.gemini/antigravity-cli/conversations',id+'.db');
 const artifact=(home:string,kind:string,id=f.source)=>join(home,'.gemini/antigravity-cli',kind,id+(kind==='annotations'?'.pbtxt':''));
 const seed=(home:string,id:string,steps:any[])=>{mkdirSync(join(home,'.gemini/antigravity-cli/conversations'),{recursive:true});const db=new DatabaseSync(file(home,id));try{db.exec('CREATE TABLE IF NOT EXISTS fixture_native(payload TEXT NOT NULL); DELETE FROM fixture_native');db.prepare('INSERT INTO fixture_native VALUES(?)').run(JSON.stringify({id,steps,status:'CASCADE_RUN_STATUS_IDLE',fingerprint:nativeAgyFingerprint(steps)}));}finally{db.close();}};
 const legacy=[USER,ANSWER],current=[...legacy,{type:'CORTEX_STEP_TYPE_INVOKE_SUBAGENT',invokeSubagent:{results:[{conversationId:child}]}},ANSWER];
 seed(a,f.source,current);seed(a,child,[USER,ANSWER]);seed(b,f.source,legacy);
 for(const [home,text]of [[a,'current artifact'],[b,'old artifact']]){mkdirSync(artifact(home,'brain'),{recursive:true});writeFileSync(join(artifact(home,'brain'),'plan.md'),text);mkdirSync(join(home,'.gemini/antigravity-cli/annotations'),{recursive:true});writeFileSync(artifact(home,'annotations'),text);}
 let failTarget=false;
 const native:NativeAgyHistoryFactory=async ctx=>({
  read:async id=>{if(failTarget&&ctx.home===b)throw Error('target readback failed');const db=new DatabaseSync(file(ctx.home,id),{readOnly:true});try{return JSON.parse(String(db.prepare('SELECT payload FROM fixture_native').get()!.payload));}finally{db.close();}},
  forkAll:async()=>{throw Error('must not fork this graph');},rewindConversation:async()=>{throw Error('must not rewind');},close:async()=>{},
 });
 f.agyChats.sharedHistory.native=native;
 f.agyChats.sharedHistory.snapshotNative=async ctx=>{const c=await native(ctx);try{return await c.read(ctx.nativeId);}finally{await c.close();}};
 f.agyChats.nativeTransfer=r=>f.agyChats.sharedHistory.transfer(r);
 f.store.exec('INSERT INTO agy_native_lineage(session_id,from_native,to_native,from_account,to_account,created_at) VALUES(?,?,?,?,?,?)',f.session.id,randomUUID(),f.source,f.b,f.a,Date.now()-10000);
 const rows=()=>f.store.all<{state:string;data:string}>('SELECT state,data FROM agy_native_route_archives ORDER BY rowid');
 return {...f,aHome:a,bHome:b,child,file,artifact,seed,legacy,current,native,rows,setTargetFailure:(v:boolean)=>{failTarget=v;},request:()=>({config:f.config,cwd:f.project,sourceHome:a,targetHome:b,nativeId:f.source}),proof:()=>agyLegacyForkPrefix({id:f.source,steps:legacy,status:'CASCADE_RUN_STATUS_IDLE',fingerprint:nativeAgyFingerprint(legacy)},{id:f.source,steps:current,status:'CASCADE_RUN_STATUS_IDLE',fingerprint:nativeAgyFingerprint(current)})!};
}
test('proved source-side legacy fork is archived intact, full graph reused, and repeated switches are idempotent',async()=>{
 const f=await fixture();try{
  const root=f.file(f.bHome,f.source),before=readFileSync(root),sourceBefore=readFileSync(f.file(f.aHome,f.source));
  const out=await f.agyChats.sharedHistory.transfer(f.request());assert.equal(out.nativeId,f.source);
  assert(lstatSync(root).isSymbolicLink());assert.equal(realpathSync(root),f.file(f.aHome,f.source));assert.equal(realpathSync(f.file(f.bHome,f.child)),f.file(f.aHome,f.child));
  const row=f.rows()[0],archive=JSON.parse(row.data);assert.equal(row.state,'committed');assert.deepEqual(readFileSync(archive.entries.find((e:any)=>e.path===root).saved),before);
  assert.equal(readFileSync(join(archive.entries.find((e:any)=>e.path===f.artifact(f.bHome,'brain')).saved,'plan.md'),'utf8'),'old artifact');
  assert.equal(readFileSync(archive.entries.find((e:any)=>e.path===f.artifact(f.bHome,'annotations')).saved,'utf8'),'old artifact');
  assert.equal(readFileSync(f.artifact(f.bHome,'annotations'),'utf8'),'current artifact');assert.deepEqual(readFileSync(f.file(f.aHome,f.source)),sourceBefore);
  await f.agyChats.sharedHistory.transfer({...f.request(),targetHome:f.aHome});await f.agyChats.sharedHistory.transfer(f.request());
  assert.equal(f.rows().length,1);assert.equal(f.agyChats.nativeOwner(f.session.id),f.a);assert.equal(f.drivers.length,1);assert.equal(f.drivers[0].sent.length,1);
 }finally{await f.cleanup();}
});

test('previously verified descendants survive native compaction clearing their invocation receipts',async()=>{
 const f=await fixture();try{
  await f.agyChats.sharedHistory.transfer(f.request());
  unlinkSync(f.file(f.bHome,f.child));
  f.seed(f.aHome,f.source,[...f.legacy,{type:'CORTEX_STEP_TYPE_GENERIC',status:'CORTEX_STEP_STATUS_CLEARED'},ANSWER]);
  const out=await f.agyChats.sharedHistory.transfer(f.request()) as any;
  assert.deepEqual(new Set(out.members.map((m:any)=>m.id)),new Set([f.source,f.child]));
  assert.equal(realpathSync(f.file(f.bHome,f.child)),f.file(f.aHome,f.child));assert.equal(f.rows().length,1);
 }finally{await f.cleanup();}
});
test('a persisted descendant registration with a changed canonical path is rejected before remounting',async()=>{
 const f=await fixture();try{
  await f.agyChats.sharedHistory.transfer(f.request());unlinkSync(f.file(f.bHome,f.child));
  f.seed(f.aHome,f.source,[...f.legacy,{type:'CORTEX_STEP_TYPE_GENERIC',status:'CORTEX_STEP_STATUS_CLEARED'},ANSWER]);
  f.store.exec('UPDATE agy_native_data_mounts SET canonical_path=? WHERE native_id=?',f.file(f.bHome,f.child),f.child);
  await assert.rejects(f.agyChats.sharedHistory.transfer(f.request()),/成员归属或路径不一致/);
  assert(!existsSync(f.file(f.bHome,f.child)));assert.equal(f.rows().length,1);
 }finally{await f.cleanup();}
});

test('unknown provenance, divergent user input, and legacy child graphs remain conflicts without moving originals',async()=>{
 for(const mode of ['lineage','input','child']){
  const f=await fixture();try{
   if(mode==='lineage')f.store.exec('DELETE FROM agy_native_lineage');else if(mode==='input')f.seed(f.bHome,f.source,[{...USER,userInput:{items:[{text:'independent work'}]}},ANSWER]);else f.seed(f.bHome,f.source,f.current.slice(0,3));
   const before=readFileSync(f.file(f.bHome,f.source));await assert.rejects(f.agyChats.sharedHistory.transfer(f.request()),/未覆盖/);
   assert.deepEqual(readFileSync(f.file(f.bHome,f.source)),before);assert.equal(f.rows().length,0);assert.equal(f.store.all('SELECT * FROM agy_native_data_mounts').length,0);
  }finally{await f.cleanup();}
 }
});
test('unknown descendant auxiliary data conflicts even when the canonical auxiliary file does not exist',async()=>{
 const f=await fixture();try{
  const path=f.artifact(f.bHome,'brain',f.child);mkdirSync(path,{recursive:true});writeFileSync(join(path,'unique.txt'),'independent child artifact');const before=readFileSync(f.file(f.bHome,f.source));
  await assert.rejects(f.agyChats.sharedHistory.transfer(f.request()),/未覆盖/);assert.deepEqual(readFileSync(f.file(f.bHome,f.source)),before);assert.equal(readFileSync(join(path,'unique.txt'),'utf8'),'independent child artifact');assert.equal(f.rows().length,0);
 }finally{await f.cleanup();}
});
test('readback failure rolls the exact original root, brain and annotation objects back without registering mounts',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),before=readFileSync(path);f.setTargetFailure(true);
  await assert.rejects(f.agyChats.sharedHistory.transfer(f.request()),/readback/);
  assert(!lstatSync(path).isSymbolicLink());assert.deepEqual(readFileSync(path),before);assert.equal(readFileSync(join(f.artifact(f.bHome,'brain'),'plan.md'),'utf8'),'old artifact');
  assert.equal(readFileSync(f.artifact(f.bHome,'annotations'),'utf8'),'old artifact');assert.equal(f.rows()[0].state,'rolled-back');assert.equal(f.store.all('SELECT * FROM agy_native_data_mounts').length,0);
 }finally{await f.cleanup();}
});
test('cancellation after the first archive rename restores every original and dispatches no input',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),before=readFileSync(path);let moved=false;
  await assert.rejects(f.agyChats.sharedHistory.transfer({...f.request(),isCancelled:()=>{if(!existsSync(path))moved=true;return moved;}}),/取消/);
  assert(moved);assert.deepEqual(readFileSync(path),before);assert.equal(f.rows()[0].state,'rolled-back');assert.equal(f.drivers[0].sent.length,1);
 }finally{await f.cleanup();}
});
test('an unfinished relocation is recovered after a new archive manager starts',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),before=readFileSync(path),ar=f.agyChats.sharedHistory.archives;
  const receipt=ar.begin(f.source,f.b,f.a,f.proof(),[path,f.artifact(f.bHome,'brain')]);let count=0;
  assert.throws(()=>ar.move(receipt,()=>{if(++count===2)throw Error('simulated process loss');}),/process loss/);
  assert(!existsSync(path));await new AgyRouteArchives(f.config,f.store).recover(f.source,f.b);
  assert.deepEqual(readFileSync(path),before);assert.equal(f.rows()[0].state,'rolled-back');
 }finally{await f.cleanup();}
});
test('rollback retains mounts and archive while canonical native files are still held, then recovers safely',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),before=readFileSync(path),ar=f.agyChats.sharedHistory.archives,check=ar.assertClosed.bind(ar);let held=true;
  ar.assertClosed=async paths=>{if(held&&paths.includes(f.file(f.aHome,f.source))&&existsSync(path)&&lstatSync(path).isSymbolicLink())throw Error('native controller exit unconfirmed');await check(paths);};
  f.setTargetFailure(true);await assert.rejects(f.agyChats.sharedHistory.transfer(f.request()),/恢复未确认/);
  assert.equal(f.rows()[0].state,'recovery-required');assert(lstatSync(path).isSymbolicLink());const receipt=JSON.parse(f.rows()[0].data);assert.deepEqual(readFileSync(receipt.entries.find((e:any)=>e.path===path).saved),before);
  held=false;f.setTargetFailure(false);await ar.recover(f.source,f.b);assert.deepEqual(readFileSync(path),before);assert.equal(f.rows()[0].state,'rolled-back');
  await f.agyChats.sharedHistory.transfer(f.request());assert.equal(f.rows()[1].state,'committed');
 }finally{await f.cleanup();}
});
test('changed archive originals are never restored as a successful rollback',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),ar=f.agyChats.sharedHistory.archives,receipt=ar.begin(f.source,f.b,f.a,f.proof(),[path]);ar.move(receipt,()=>{});
  writeFileSync(receipt.entries[0].saved,'changed archive');await assert.rejects(ar.rollback(receipt),/恢复未确认/);
  assert(!existsSync(path));assert.equal(readFileSync(receipt.entries[0].saved,'utf8'),'changed archive');assert.equal(f.rows()[0].state,'recovery-required');
 }finally{await f.cleanup();}
});
test('same native root or descendant aliases remain exclusive across otherwise independent app sessions',async()=>{
 const f=await fixture();try{
  await f.agyChats.sharedHistory.transfer(f.request());
  const alias=f.agyChats.create({id:randomUUID(),workspace_id:f.session.workspace_id,title:'native alias'});
  f.store.exec('UPDATE agy_chats SET native_id=?,account_id=? WHERE id=?',f.source,f.b,alias.id);
  await assert.rejects(f.agyChats.send(alias.id,{operation_id:randomUUID(),message:'must not duplicate history writer'}),/原生历史/);
  f.store.exec('UPDATE agy_chats SET native_id=? WHERE id=?',f.child,alias.id);
  await assert.rejects(f.agyChats.send(alias.id,{operation_id:randomUUID(),message:'must not open a shared child'}),/原生历史/);
  assert.equal(f.drivers.length,1);assert.equal(f.store.all('SELECT id FROM agy_chat_runs WHERE session_id=?',alias.id).length,0);
 }finally{await f.cleanup();}
});

test('ordinary send automatically recovers a confirmed interrupted archive before dispatching the new prompt once',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),before=readFileSync(path),ar=f.agyChats.sharedHistory.archives;
  const receipt=ar.begin(f.source,f.b,f.a,f.proof(),[path],[f.source,f.child]);ar.move(receipt,()=>{});
  assert.equal(ar.pending(f.source).length,1);const operation=randomUUID();
  await f.send('one new explicit prompt',operation);await waitFor(()=>f.drivers.length===2&&f.drivers[1].sent.length===1);
  assert.deepEqual(readFileSync(path),before);assert.equal(f.rows()[0].state,'rolled-back');assert.equal(f.drivers[1].sent[0],'one new explicit prompt');
  await f.send('one new explicit prompt',operation);assert.equal(f.drivers[1].sent.length,1);
  f.drivers[1].result();
 }finally{await f.cleanup();}
});
test('unknown controller exit remains gated even when no database descriptor is currently open',async()=>{
 for(const stage of ['before-archive','after-mount']){
  const f=await fixture();try{
   f.agyChats.sharedHistory.archives.assertClosed=async()=>{};
   f.agyChats.sharedHistory.native=async ctx=>{const client=await f.native(ctx);return {...client,close:async()=>{if(ctx.home===(stage==='before-archive'?f.aHome:f.bHome))throw Object.assign(Error('历史控制进程退出未确认'),{code:'AGY_HISTORY_EXIT_UNCONFIRMED',controller:{wrapperPid:12345,nativeId:f.source,controlDirectory:'private-fixture',snapshotOnly:false}});}};};
   const path=f.file(f.bHome,f.source),before=readFileSync(path);
   await assert.rejects(f.agyChats.sharedHistory.transfer(f.request()),/退出未确认/);
   const receipt=JSON.parse(f.rows()[0].data);assert.equal(f.rows()[0].state,'recovery-required');assert.equal(receipt.unconfirmedController.wrapperPid,12345);
   assert.equal(f.agyChats.sharedHistory.canUse(f.source,f.a),false);
   if(stage==='after-mount'){assert(lstatSync(path).isSymbolicLink());assert.deepEqual(readFileSync(receipt.entries.find((e:any)=>e.path===path).saved),before);}else assert.deepEqual(readFileSync(path),before);
   await assert.rejects(f.agyChats.sharedHistory.archives.recoverNative(f.source),/恢复未确认/);
   assert.equal(f.rows()[0].state,'recovery-required');
  }finally{await f.cleanup();}
 }
});
test('uncheckpointed SQLite WAL and SHM are relocated and restored with committed records intact',async()=>{
 const f=await fixture();try{
  const path=f.file(f.bHome,f.source),child=spawnSync(process.execPath,['--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite';const d=new DatabaseSync(process.argv[1]);d.exec(\"PRAGMA journal_mode=WAL; CREATE TABLE wal_evidence(value TEXT); INSERT INTO wal_evidence VALUES('committed before interruption')\");process.exit(0);",path],{encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);assert(existsSync(path+'-wal'));
  const paths=[path,path+'-wal',path+'-shm'].filter(existsSync),bytes=new Map(paths.map(p=>[p,readFileSync(p)])),ar=f.agyChats.sharedHistory.archives;
  await ar.assertClosed(paths);const receipt=ar.begin(f.source,f.b,f.a,f.proof(),paths);ar.move(receipt,()=>{});
  for(const p of paths)assert(!existsSync(p));await ar.recoverNative(f.source);
  for(const p of paths)assert.deepEqual(readFileSync(p),bytes.get(p));
  const db=new DatabaseSync(path,{readOnly:true});try{assert.equal(db.prepare('SELECT value FROM wal_evidence').get()!.value,'committed before interruption');}finally{db.close();}
  assert.equal(f.rows()[0].state,'rolled-back');
 }finally{await f.cleanup();}
});
