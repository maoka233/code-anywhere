import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync,readFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.js';
import {newPairCode} from '../server/auth.js';
import {FakeChatDriver} from './claude-chat-helper.js';
import {importRetiredClaudeHistory} from '../server/claude-history-import.js';

async function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'pa-claude-delete-')),drivers:FakeChatDriver[]=[];
 const ctx=await createApp({dataDir:dir,port:4419},undefined,c=>{const d=new FakeChatDriver(c);drivers.push(d);return d;});await ctx.app.ready();
 const code=newPairCode(ctx.store,ctx.config),pair=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4419'},payload:{code:code.code}});
 const headers={origin:'http://127.0.0.1:4419',cookie:pair.cookies[0].name+'='+pair.cookies[0].value};
 const p=ctx.claudeChats.connections.save({name:'Fixture',baseUrl:'https://fixture.invalid',apiKey:'only-test-key',model:'fixture'});ctx.claudeChats.connections.setDefault(p.id);
 const create=()=>ctx.claudeChats.create({id:randomUUID(),workspace_id:ctx.store.workspaces()[0].id,profile_id:p.id});const session=create();
 const native=new Map<string,{lastModified:number;fileSize:number}>(),removed:string[]=[];
 ctx.claudeChats.deletion.native={info:async id=>native.get(id),remove:async id=>{removed.push(id);native.delete(id);}};
 const request=(method:any,path:string,payload?:any)=>ctx.app.inject({method,url:'/api/claude-chat/'+path,headers,payload});
 const preview=async(id=session.id)=>{const r=await request('GET',id+'/delete-preview');assert.equal(r.statusCode,200,r.body);return r.json();};
 const remove=async(id=session.id)=>request('DELETE',id,{operation_id:randomUUID(),confirmed:true,expected_revision:(await preview(id)).revision});
 const upload=(id=session.id)=>{const path=join(dir,'claude-chat-uploads',id,randomUUID()+'-note.txt');mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,'ATTACHMENT');ctx.store.exec('INSERT INTO claude_chat_uploads VALUES(?,?,?,?,?,?)',randomUUID(),id,path,'note.txt','text/plain',10);return path;};
 return {...ctx,dir,drivers,session,create,request,preview,remove,upload,native,removed,headers,async close(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}
test('Claude delete removes indexes, messages, native history and exclusive uploads; repeat does not run tools',async()=>{
 const f=await fixture();try{
  const id=f.session.id,path=f.upload(),nativeId=randomUUID();f.native.set(nativeId,{lastModified:100,fileSize:128});f.store.exec('UPDATE claude_chats SET native_id=? WHERE id=?',nativeId,id);
  const r=await f.claudeChats.ensure(id);f.store.exec('INSERT INTO claude_chat_messages VALUES(?,?,?,?,?)',randomUUID(),id,'test',Date.now(),JSON.stringify({text:'SECRET CHAT CONTENT'}));
  const preview=await f.preview();assert.equal(preview.canDelete,true);assert.equal(preview.cleanupFiles,2);
  const body={operation_id:randomUUID(),confirmed:true,expected_revision:preview.revision},result=await f.request('DELETE',id,body);assert.equal(result.statusCode,200,result.body);assert.equal(result.json().cleanup.complete,true);assert.equal(existsSync(path),false);assert.equal(r.driver.alive,false);assert.deepEqual(f.removed,[nativeId]);
  for(const t of ['claude_chats','claude_chat_runs','claude_chat_messages','claude_chat_uploads','claude_chat_ops'])assert.equal(f.store.all('SELECT * FROM '+t).length,0,t);
  assert.equal((await f.request('GET',id+'/snapshot')).statusCode,410);assert.equal((await f.request('GET',id+'/metadata')).statusCode,410);
  const repeat=await f.request('DELETE',id,body);assert.equal(repeat.statusCode,200);assert.equal(repeat.json().duplicate,true);assert.equal(f.removed.length,1);
  assert.throws(()=>f.claudeChats.create({...f.session,id}),/已删除/);assert.equal(f.drivers.flatMap(d=>d.calls).length,0);
 }finally{await f.close();}
});
test('confirmed Claude deletion refuses stale snapshots, missing confirmation, active tasks and waiting approval',async()=>{
 const f=await fixture();try{
  const id=f.session.id,p=await f.preview();await f.claudeChats.update(id,{revision:1,title:'Changed'});
  assert.equal((await f.request('DELETE',id,{operation_id:randomUUID(),confirmed:true,expected_revision:p.revision})).statusCode,409);
  assert.equal((await f.request('DELETE',id,{operation_id:randomUUID(),expected_revision:p.revision})).statusCode,400);
  await f.claudeChats.send(id,{operation_id:randomUUID(),message:'work'});assert.equal((await f.preview()).canDelete,false);assert.equal((await f.remove()).statusCode,409);
  const pending=f.drivers[0].ctx.onPermission('Read',{file:'test'},{signal:new AbortController().signal,requestId:'waiting'});assert.equal((await f.preview()).canDelete,false);
  await f.claudeChats.stop(id,randomUUID());await pending;assert.equal((await f.remove()).statusCode,200);
 }finally{await f.close();}
});
test('background tasks block archive and deletion even after foreground completion',async()=>{
 const f=await fixture();try{
  const r=await f.claudeChats.ensure(f.session.id);r.view.tasks=[{id:'task',description:'Background test',state:'running'}];
  assert.match((await f.preview()).reason,/后台/);await assert.rejects(f.claudeChats.update(f.session.id,{revision:1,archived:true}),/后台/);
  r.view.tasks=[];assert.equal((await f.remove()).statusCode,200);
 }finally{await f.close();}
});
test('archive and restore are not deletion and work with a removed profile; archived metadata never starts a worker',async()=>{
 const f=await fixture();try{
  const id=f.session.id,path=f.upload();await f.claudeChats.ensure(id);const get=f.claudeChats.connections.get.bind(f.claudeChats.connections);f.claudeChats.connections.get=()=>{throw Error('profile no longer exists');};
  const renamed=await f.claudeChats.update(id,{revision:1,title:'Keep history'});const archived=await f.claudeChats.update(id,{revision:renamed.revision,archived:true});assert.equal(archived.archived,1);assert.equal(f.drivers[0].alive,false);assert.equal(existsSync(path),true);
  assert.equal((await f.request('GET',id+'/metadata')).statusCode,200);assert.equal(f.drivers.length,1);await assert.rejects(f.claudeChats.ensure(id),/先恢复/);
  const restored=await f.claudeChats.update(id,{revision:archived.revision,archived:false});assert.equal(restored.archived,0);f.claudeChats.connections.get=get;assert.equal((await f.remove()).statusCode,200);
 }finally{await f.close();}
});
test('shared native history and attachments survive until the final registered conversation is deleted',async()=>{
 const f=await fixture();try{
  const a=f.session,b=f.create(),nativeId=randomUUID(),path=f.upload(a.id);f.native.set(nativeId,{lastModified:1,fileSize:90});f.store.exec('UPDATE claude_chats SET native_id=?',nativeId);
  f.store.exec('INSERT INTO claude_chat_uploads VALUES(?,?,?,?,?,?)',randomUUID(),b.id,path,'shared','text/plain',10);
  assert.equal((await f.preview(a.id)).sharedFiles,2);assert.equal((await f.remove(a.id)).statusCode,200);assert.equal(existsSync(path),true);assert.equal(f.removed.length,0);
  assert.equal((await f.remove(b.id)).statusCode,200);assert.equal(existsSync(path),false);assert.deepEqual(f.removed,[nativeId]);
 }finally{await f.close();}
});
test('attachment cleanup never removes a project/source file or follows a symlink',async()=>{
 const f=await fixture();try{
  const source=join(f.dir,'original.txt');writeFileSync(source,'ORIGINAL');const dir=join(f.dir,'claude-chat-uploads',f.session.id);mkdirSync(dir,{recursive:true});const link=join(dir,'link.txt');symlinkSync(source,link);
  f.store.exec('INSERT INTO claude_chat_uploads VALUES(?,?,?,?,?,?)',randomUUID(),f.session.id,source,'source.txt','text/plain',8);
  assert.equal((await f.preview()).outsideManagedFiles,2);assert.equal((await f.remove()).statusCode,200);assert.equal(readFileSync(source,'utf8'),'ORIGINAL');assert.equal(existsSync(link),true);
 }finally{await f.close();}
});
test('native deletion error persists exact retry work; no chat resurrection or changed-file deletion',async()=>{
 const f=await fixture();try{
  const id=f.session.id,nativeId=randomUUID();f.native.set(nativeId,{lastModified:1,fileSize:80});f.store.exec('UPDATE claude_chats SET native_id=? WHERE id=?',nativeId,id);
  const remove=f.claudeChats.deletion.native.remove;f.claudeChats.deletion.native.remove=async()=>{throw Error('EPERM');};const result=await f.remove();assert.equal(result.statusCode,200);assert.equal(result.json().cleanup.pendingFiles,1);
  f.native.set(nativeId,{lastModified:2,fileSize:90});f.claudeChats.deletion.native.remove=remove;await f.claudeChats.deletion.clean();assert.equal(f.removed.length,0);assert.equal(f.claudeChats.deletion.receipt(id).cleanup!.pendingFiles,1);
  f.native.set(nativeId,{lastModified:1,fileSize:80});await f.claudeChats.deletion.clean();assert.equal(f.claudeChats.deletion.receipt(id).cleanup!.complete,true);assert.deepEqual(f.removed,[nativeId]);
 }finally{await f.close();}
});
test('deleting migrated terminal history cannot reimport it on restart',async()=>{
 const f=await fixture();try{
  const id=f.session.id;f.store.db.exec('CREATE TABLE claude_terminals(id TEXT PRIMARY KEY,native_id TEXT,state TEXT,workspace_id TEXT,title TEXT,profile_id TEXT,created_at INTEGER,updated_at INTEGER)');
  f.store.exec('INSERT INTO claude_terminals VALUES(?,?,?,?,?,?,?,?)',id,randomUUID(),'exited',f.session.workspace_id,'Imported',f.session.profile_id,1,1);
  assert.equal((await f.remove()).statusCode,200);assert.equal(f.store.all('SELECT * FROM claude_terminals').length,0);
  f.store.exec('INSERT INTO claude_terminals VALUES(?,?,?,?,?,?,?,?)',id,randomUUID(),'exited',f.session.workspace_id,'Old backup',f.session.profile_id,1,1);
  assert.deepEqual(await importRetiredClaudeHistory(f.claudeChats),[]);assert.equal(f.store.all('SELECT * FROM claude_chats').length,0);
 }finally{await f.close();}
});
test('send admission and late metadata cannot recreate a deleted session',async()=>{
 const f=await fixture();try{
  const id=f.session.id,p=await f.preview();
  const deleting=f.claudeChats.deletion.remove(id,{operation_id:randomUUID(),confirmed:true,expected_revision:p.revision});const sending=f.claudeChats.send(id,{operation_id:randomUUID(),message:'do not execute'});
  const rejected=assert.rejects(sending,/已删除/);assert.equal((await deleting).deleted,true);await rejected;assert.equal(f.drivers.flatMap(d=>d.calls).length,0);
 }finally{await f.close();}
});
test('deletion emits a cross-device notification with no transcript or attachment content',async()=>{
 const f=await fixture();try{const received:any[]=[];f.events.on('event',e=>received.push(e));assert.equal((await f.remove()).statusCode,200);const event=received.find(e=>e.type==='claude_session_deleted');assert.deepEqual(event.data,{id:f.session.id});assert.equal(event.session_id,null);assert.equal((await f.app.inject({method:'DELETE',url:'/api/claude-chat/'+f.session.id,headers:{origin:'http://127.0.0.1:4419'}})).statusCode,401);}finally{await f.close();}
});
