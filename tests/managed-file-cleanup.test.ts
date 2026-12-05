import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,existsSync,utimesSync,renameSync,symlinkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,until} from './helpers.js';
import {Store,uid} from '../server/store.js';
import {ownedCandidate,enqueueOwnedFiles,cleanQueuedFiles,deletionStorage} from '../server/managed-file-cleanup.js';
import {orphanPlan,applyOrphanPlan} from '../server/storage-maintenance.js';
async function native(f:Awaited<ReturnType<typeof fixture>>,text='isolated cleanup test'){
 const s=await f.session();await f.manager.command(s.id,{operation_id:uid(),type:'prompt',message:text});await until(()=>f.instances.some(r=>r.path===s.pi_path&&r.calls.some(c=>c.type==='prompt')));const r=f.instances.find(r=>r.path===s.pi_path)!;r.finish();await until(()=>!f.manager.currentRun(s.id));return {s,r};
}
function attachment(f:Awaited<ReturnType<typeof fixture>>,sessionId:string,name='sample.txt'){
 const id=uid(),folder=join(f.dir,'uploads',id);mkdirSync(folder);const path=join(folder,name);writeFileSync(path,'OWN_UPLOAD_BYTES');f.store.exec('INSERT INTO uploads VALUES(?,?,?,?,?,?,?)',id,sessionId,name,path,'text/plain',16,Date.now());return{id,path,folder};
}
async function remove(f:Awaited<ReturnType<typeof fixture>>,id:string){const p=await f.app.inject({url:`/api/sessions/${id}/delete-preview`,headers:f.headers});assert.equal(p.statusCode,200,p.body);const r=await f.app.inject({method:'DELETE',url:`/api/sessions/${id}`,headers:f.headers,payload:{operation_id:uid(),confirmed:true,expected_revision:p.json().revision}});assert.equal(r.statusCode,200,r.body);return r.json();}
function retire(f:Awaited<ReturnType<typeof fixture>>,path:string,kind:'native'|'upload'){
 const owner=uid(),c=ownedCandidate(f.config,path,kind,owner)!;f.store.transaction(()=>{f.store.exec('INSERT INTO deleted_sessions VALUES(?,?,?,?)',owner,uid(),Date.now(),0);enqueueOwnedFiles(f.store,owner,[c]);});return{owner,c};
}
test('deletion removes exclusive JSONL and upload copy but preserves source and project files',async()=>{
 const f=await fixture();try{const {s}=await native(f),file=attachment(f,s.id),source=join(f.ws.path,'source.txt');writeFileSync(source,'SOURCE_BYTES');const receipt=await remove(f,s.id);assert.equal(receipt.cleanup.complete,true);assert.equal(receipt.cleanup.removedFiles,2);assert.equal(existsSync(s.pi_path),false);assert.equal(existsSync(file.path),false);assert.equal(existsSync(file.folder),false);assert.equal(readFileSync(source,'utf8'),'SOURCE_BYTES');}finally{await f.close();}
});
test('shared attachment survives parent deletion and is removed when the last branch is deleted',async()=>{
 const f=await fixture();try{const p=await native(f,'parent'),c=await native(f,'child'),file=attachment(f,p.s.id);f.store.exec('INSERT INTO session_branches VALUES(?,?,?,?,?)',c.s.id,p.s.id,'m0','edit',Date.now());c.r.message({role:'user',content:'Inherited local attachment '+file.path,timestamp:Date.now()});const childBefore=readFileSync(c.s.pi_path);let receipt=await remove(f,p.s.id);assert.equal(receipt.cleanup.preservedFiles,1);assert.equal(existsSync(p.s.pi_path),false);assert.ok(existsSync(file.path));assert.deepEqual(readFileSync(c.s.pi_path),childBefore);assert.equal(f.store.attachments(c.s.id).length,1);receipt=await remove(f,c.s.id);assert.equal(receipt.cleanup.removedFiles,2);assert.equal(existsSync(file.path),false);assert.equal(existsSync(c.s.pi_path),false);}finally{await f.close();}
});
test('cleanup manifest survives reopening the database and is idempotent',async()=>{
 const f=await fixture();try{const path=join(f.dir,'sessions',uid()+'.jsonl');writeFileSync(path,'PRIVATE_OLD_RECORD');const {owner}=retire(f,path,'native');const reopened=new Store(f.dir);try{const first=cleanQueuedFiles(f.config,reopened,owner);assert.equal(first.removedFiles,1);assert.equal(existsSync(path),false);assert.equal(cleanQueuedFiles(f.config,reopened,owner).removedFiles,0);assert.equal(deletionStorage(reopened,owner).complete,true);}finally{reopened.close();}}finally{await f.close();}
});
test('changed file identity stays pending instead of deleting replacement bytes',async()=>{
 const f=await fixture();try{const path=join(f.dir,'sessions',uid()+'.jsonl');writeFileSync(path,'original');const {owner}=retire(f,path,'native');renameSync(path,path+'.held');writeFileSync(path,'NEW_REPLACEMENT_MUST_SURVIVE');const r=cleanQueuedFiles(f.config,f.store,owner);assert.equal(r.pendingFiles,1);assert.equal(readFileSync(path,'utf8'),'NEW_REPLACEMENT_MUST_SURVIVE');assert.equal(deletionStorage(f.store,owner).complete,false);assert.equal(f.store.one<any>('SELECT error_code FROM managed_file_cleanup WHERE path=?',path)?.error_code,'file_changed_after_confirmation');}finally{await f.close();}
});
test('symlinks and files outside managed directories never delete external targets',async()=>{
 const f=await fixture();try{const external=join(f.ws.path,'actual-project.jsonl');writeFileSync(external,'KEEP_PROJECT');assert.throws(()=>ownedCandidate(f.config,external,'native',uid()),/outside/);const path=join(f.dir,'sessions',uid()+'.jsonl');writeFileSync(path,'old');const {owner}=retire(f,path,'native');unlinkSync(path);symlinkSync(external,path);assert.equal(cleanQueuedFiles(f.config,f.store,owner).pendingFiles,1);assert.equal(readFileSync(external,'utf8'),'KEEP_PROJECT');assert.ok(existsSync(path));}finally{await f.close();}
});
test('ownership checks reject an uploads root replaced by a symlink',async()=>{
 const f=await fixture();try{const uploads=join(f.dir,'uploads'),outside=join(f.ws.path,'uploads');mkdirSync(outside);const id=uid();mkdirSync(join(outside,id));writeFileSync(join(outside,id,'x.txt'),'KEEP');renameSync(uploads,uploads+'.held');symlinkSync(outside,uploads);assert.throws(()=>ownedCandidate(f.config,join(uploads,id,'x.txt'),'upload',uid()),/symlink/);assert.equal(readFileSync(join(outside,id,'x.txt'),'utf8'),'KEEP');}finally{await f.close();}
});
test('queued cleanup rechecks newly registered shared references before unlinking',async()=>{
 const f=await fixture();try{const s=await f.session(),file=attachment(f,s.id);f.store.exec('DELETE FROM uploads WHERE id=?',file.id);const {owner}=retire(f,file.path,'upload');f.store.exec('INSERT INTO uploads VALUES(?,?,?,?,?,?,?)',uid(),s.id,'sample.txt',file.path,'text/plain',16,Date.now());const result=cleanQueuedFiles(f.config,f.store,owner);assert.equal(result.preservedFiles,1);assert.equal(existsSync(file.path),true);assert.equal(deletionStorage(f.store,owner).complete,true);}finally{await f.close();}
});
test('legacy sweep needs a deletion receipt for JSONL and leaves unknown native branches alone',async()=>{
 const f=await fixture();try{const id=uid(),known=join(f.dir,'sessions',id+'.jsonl'),unknown=join(f.dir,'sessions',uid()+'.jsonl');writeFileSync(known,'OLD_DELETED_RECORD');writeFileSync(unknown,'UNCONFIRMED_NATIVE_BRANCH');f.store.exec('INSERT INTO deleted_sessions VALUES(?,?,?,?)',id,uid(),Date.now(),0);const p=orphanPlan(f.config,f.store);assert.equal(p.files.length,1);assert.equal(p.unknownFiles,1);const result=applyOrphanPlan(f.config,f.store,p);assert.equal(result.removedFiles,1);assert.equal(existsSync(known),false);assert.equal(readFileSync(unknown,'utf8'),'UNCONFIRMED_NATIVE_BRANCH');}finally{await f.close();}
});
test('legacy upload sweep preserves recent copies and transcript-only references',async()=>{
 const f=await fixture();try{const {s,r}=await native(f),old=attachment(f,s.id,'old.txt'),recent=attachment(f,s.id,'recent.txt'),referenced=attachment(f,s.id,'referenced.txt');f.store.exec('DELETE FROM uploads WHERE session_id=?',s.id);const yesterday=new Date(Date.now()-48*3600000);utimesSync(old.path,yesterday,yesterday);utimesSync(referenced.path,yesterday,yesterday);r.message({role:'user',content:'Keep '+referenced.path,timestamp:Date.now()});const p=orphanPlan(f.config,f.store);assert.deepEqual(p.files.map(x=>x.path),[old.path]);const result=applyOrphanPlan(f.config,f.store,p);assert.equal(result.removedFiles,1);assert.equal(existsSync(old.path),false);assert.equal(existsSync(recent.path),true);assert.equal(existsSync(referenced.path),true);}finally{await f.close();}
});
test('sweep and queued removal defer while a task is running, without aborting it',async()=>{
 const f=await fixture();try{const path=join(f.dir,'sessions',uid()+'.jsonl');writeFileSync(path,'old');const {owner}=retire(f,path,'native');const s=await f.session();await f.manager.command(s.id,{operation_id:uid(),type:'prompt',message:'continue'});assert.equal(orphanPlan(f.config,f.store).deferred,true);assert.equal(cleanQueuedFiles(f.config,f.store,owner).deferred,true);assert.equal(existsSync(path),true);assert.equal(f.instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='abort').length,0),0);}finally{await f.close();}
});
