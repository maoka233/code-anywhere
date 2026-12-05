import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,until} from './helpers.js';
import {uid} from '../server/store.js';
import {clearSessionLocalState} from '../web/session-client.js';
async function completed(f:Awaited<ReturnType<typeof fixture>>,text='own deletion test'){
  const s=await f.session(),operation=uid();await f.manager.command(s.id,{operation_id:operation,type:'prompt',message:text});
  await until(()=>f.instances.some(r=>r.path===s.pi_path&&r.calls.some(c=>c.type==='prompt')));const r=f.instances.find(r=>r.path===s.pi_path)!;r.finish();await until(()=>!f.manager.currentRun(s.id));return {s,r,operation};
}
async function preview(f:Awaited<ReturnType<typeof fixture>>,id:string){const r=await f.app.inject({url:`/api/sessions/${id}/delete-preview`,headers:f.headers});assert.equal(r.statusCode,200,r.body);return r.json();}
async function remove(f:Awaited<ReturnType<typeof fixture>>,id:string,p:any,operation=uid()){
 return f.app.inject({method:'DELETE',url:`/api/sessions/${id}`,headers:f.headers,payload:{operation_id:operation,confirmed:true,expected_revision:p.revision}});
}
test('confirmed deletion removes application records and the exclusive native file after closing Pi',async()=>{
 const f=await fixture();try{const {s,r}=await completed(f);const before=readFileSync(s.pi_path);const p=await preview(f,s.id);assert.equal(p.storagePolicy,'remove-exclusive-managed-files');assert.equal(p.cleanupFiles,1);assert.equal(p.runCount,1);const result=await remove(f,s.id,p);assert.equal(result.statusCode,200,result.body);assert.equal(result.json().retainedNativeFiles,false);assert.equal(result.json().cleanup.complete,true);assert.equal(result.json().cleanup.removedFiles,1);assert.equal(result.json().cleanup.removedBytes,before.length);assert.equal(f.store.session(s.id),undefined);assert.equal(r.alive,false);assert.equal(f.store.runs(s.id).length,0);assert.equal(f.store.all('SELECT * FROM commands WHERE session_id=?',s.id).length,0);assert.equal(f.store.all('SELECT * FROM events WHERE session_id=?',s.id).length,0);assert.equal(existsSync(s.pi_path),false);assert.equal((await f.app.inject({url:`/api/sessions/${s.id}/transcript`,headers:f.headers})).statusCode,404);assert.ok(f.store.events(0).some(e=>e.type==='session_deleted'&&e.data.id===s.id));}finally{await f.close();}
});
test('cancel means no DELETE call; malformed or stale confirmation cannot remove records',async()=>{
 const f=await fixture();try{const {s}=await completed(f),p=await preview(f,s.id);assert.ok(f.store.session(s.id));let r=await f.app.inject({method:'DELETE',url:`/api/sessions/${s.id}`,headers:f.headers,payload:{operation_id:uid(),confirmed:false,expected_revision:p.revision}});assert.equal(r.statusCode,400);await f.app.inject({method:'PATCH',url:`/api/sessions/${s.id}`,headers:f.headers,payload:{title:'changed since confirmation'}});r=await remove(f,s.id,p);assert.equal(r.statusCode,409,r.body);assert.ok(f.store.session(s.id));}finally{await f.close();}
});
test('running and queued sessions cannot be deleted or implicitly aborted',async()=>{
 const f=await fixture();try{for(let i=0;i<2;i++){const s=await f.session();await f.manager.command(s.id,{operation_id:uid(),type:'prompt',message:'running fixture '+i});const p=await preview(f,s.id);assert.equal(p.canDelete,false);assert.equal((await remove(f,s.id,p)).statusCode,409);assert.ok(f.store.session(s.id));}assert.equal(f.instances.reduce((n,r)=>n+r.calls.filter(c=>c.type==='abort').length,0),0);}finally{await f.close();}
});
test('deleting an archived session updates counts without needing restoration first',async()=>{
 const f=await fixture();try{const {s}=await completed(f);await f.app.inject({method:'PATCH',url:`/api/sessions/${s.id}`,headers:f.headers,payload:{archived:true}});const p=await preview(f,s.id);assert.equal(p.archived,true);assert.equal((await remove(f,s.id,p)).statusCode,200);assert.equal(f.store.sessionCounts().archived,0);assert.equal(f.store.sessions(true).length,0);}finally{await f.close();}
});
test('deleting a parent preserves child history, inherited attachment access and workspace files',async()=>{
 const f=await fixture();try{const parent=await completed(f,'parent'),child=await completed(f,'child');f.store.exec('INSERT INTO session_branches VALUES(?,?,?,?,?)',child.s.id,parent.s.id,'m0','edit',Date.now());const uploadId=uid(),folder=join(f.config.dataDir,'uploads',uploadId);mkdirSync(folder);const path=join(folder,'shared.txt');writeFileSync(path,'shared bytes');f.store.exec('INSERT INTO uploads VALUES(?,?,?,?,?,?,?)',uploadId,parent.s.id,'shared.txt',path,'text/plain',12,Date.now());
  // This models an older branch whose transcript inherited a path without an upload row.
  child.r.message({role:'user',content:'Earlier attachment '+path,timestamp:Date.now()});const before=readFileSync(child.s.pi_path);const project=join(f.ws.path,'do-not-delete.ts');writeFileSync(project,'original project');
  const p=await preview(f,parent.s.id);assert.equal(p.branchCount,1);assert.equal((await remove(f,parent.s.id,p)).statusCode,200);assert.ok(f.store.session(child.s.id));assert.equal(f.store.lineage(child.s.id).parent,null);assert.deepEqual(readFileSync(child.s.pi_path),before);assert.equal(readFileSync(project,'utf8'),'original project');assert.equal(readFileSync(path,'utf8'),'shared bytes');const inherited=f.store.attachments(child.s.id);assert.equal(inherited.length,1);assert.equal((await f.app.inject({url:'/api/uploads/'+inherited[0].id,headers:f.headers})).statusCode,200);
 }finally{await f.close();}
});
test('deleting only a branch does not remove its parent or sibling',async()=>{
 const f=await fixture();try{const p=await completed(f,'parent'),a=await completed(f,'branch A'),b=await completed(f,'branch B');for(const c of[a,b])f.store.exec('INSERT INTO session_branches VALUES(?,?,?,?,?)',c.s.id,p.s.id,'m0','edit',Date.now());const pBefore=readFileSync(p.s.pi_path),bBefore=readFileSync(b.s.pi_path);assert.equal((await remove(f,a.s.id,await preview(f,a.s.id))).statusCode,200);assert.deepEqual(readFileSync(p.s.pi_path),pBefore);assert.deepEqual(readFileSync(b.s.pi_path),bBefore);assert.equal(f.store.lineage(p.s.id).branches[0].id,b.s.id);}finally{await f.close();}
});
test('duplicate deletion is idempotent and deleted IDs or retired operations cannot resurrect a task',async()=>{
 const f=await fixture();try{const {s,operation}=await completed(f),p=await preview(f,s.id),deletion=uid();const a=await remove(f,s.id,p,deletion),b=await remove(f,s.id,p,deletion);assert.equal(a.statusCode,200,a.body);assert.equal(b.statusCode,200,b.body);assert.equal(b.json().duplicate,true);const restore=await f.app.inject({method:'POST',url:'/api/sessions',headers:f.headers,payload:{id:s.id,workspace_id:s.workspace_id}});assert.equal(restore.statusCode,410);const other=await f.session();await assert.rejects(()=>f.manager.command(other.id,{operation_id:operation,type:'prompt',message:'do not resurrect'}),/已删除/);assert.equal((await remove(f,other.id,await preview(f,other.id),deletion)).statusCode,409);assert.ok(f.store.session(other.id));}finally{await f.close();}
});
test('deletion requires paired device and matching origin',async()=>{
 const f=await fixture();try{const {s}=await completed(f),p=await preview(f,s.id),payload={operation_id:uid(),confirmed:true,expected_revision:p.revision};assert.equal((await f.app.inject({method:'DELETE',url:`/api/sessions/${s.id}`,headers:{origin:'http://127.0.0.1:4317'},payload})).statusCode,401);assert.equal((await f.app.inject({method:'DELETE',url:`/api/sessions/${s.id}`,headers:{...f.headers,origin:'https://other.invalid'},payload})).statusCode,403);assert.ok(f.store.session(s.id));}finally{await f.close();}
});
test('local cache removal is per session and does not discard another conversation draft',()=>{
 const values=new Map([['pa.active','one'],['pa.draft.one','old'],['pa.outbox.one','old'],['pa.attachments.one','old'],['pa.revision.one','old'],['pa.draft.two','keep']]);clearSessionLocalState({getItem:k=>values.get(k)||null,removeItem:k=>{values.delete(k);}},'one');assert.deepEqual([...values],[['pa.draft.two','keep']]);
});
