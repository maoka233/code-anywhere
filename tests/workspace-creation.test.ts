import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,realpathSync,statSync,symlinkSync,lstatSync,chmodSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';

async function fixture(){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-workspace-create-')));
 const ctx=await createApp({dataDir:join(dir,'data'),port:4471});await ctx.app.ready();
 const origin='http://127.0.0.1:4471',pair=newPairCode(ctx.store,ctx.config);
 const paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code}});
 assert.equal(paired.statusCode,200);const headers={origin,cookie:paired.cookies[0].name+'='+paired.cookies[0].value};
 const add=(path:string,name='New workspace')=>ctx.app.inject({method:'POST',url:'/api/workspaces',headers,payload:{name,path}});
 const counts=()=>Object.fromEntries(['workspaces','sessions','runs','claude_chats','claude_chat_runs','agy_chats','agy_chat_runs'].map(t=>[t,ctx.store.one<any>('SELECT count(*) n FROM '+t).n]));
 return {...ctx,dir,headers,add,counts,async close(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}

test('explicit workspace add creates the real directory and every missing parent, without starting sessions or tasks',async()=>{
 const f=await fixture();try{const before=f.counts(),path=join(f.dir,'new','nested','项目 with spaces'),r=await f.add(path);assert.equal(r.statusCode,200,r.body);assert(statSync(path).isDirectory());assert.equal(r.json().path,realpathSync(path));assert.equal(f.store.workspace(r.json().id)?.path,path);assert.deepEqual(f.counts(),{...before,workspaces:before.workspaces+1});assert.equal(f.store.events(0).filter(e=>e.type==='workspaces_changed').length,1);assert.equal((await f.app.inject({url:'/api/health'})).json().features.workspaceCreation,'ensure-directory-v1');}finally{await f.close();}
});
test('existing directory and file contents are reused without changes or permission replacement',async()=>{
 const f=await fixture();try{const path=join(f.dir,'existing');mkdirSync(path,{mode:0o700});writeFileSync(join(path,'owner.txt'),'OWNER BYTES');const mode=statSync(path).mode,r=await f.add(path);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().path,path);assert.equal(readFileSync(join(path,'owner.txt'),'utf8'),'OWNER BYTES');assert.equal(statSync(path).mode,mode);}finally{await f.close();}
});
test('repeated and simultaneous adds reuse one canonical workspace without renaming it',async()=>{
 const f=await fixture();try{const path=join(f.dir,'new-project'),before=f.counts();const results=await Promise.all([f.add(path,'First name'),f.add(path+'/','Second name'),f.add(path,'Retry')]);for(const r of results)assert.equal(r.statusCode,200,r.body);assert.equal(new Set(results.map(r=>r.json().id)).size,1);assert.equal(new Set(results.map(r=>r.json().name)).size,1);assert.equal(f.counts().workspaces,before.workspaces+1);assert.equal(f.store.events(0).filter(e=>e.type==='workspaces_changed').length,1);}finally{await f.close();}
});
test('existing directory aliases deduplicate, including creation under a valid symlinked parent',async()=>{
 const f=await fixture();try{const actual=join(f.dir,'actual'),alias=join(f.dir,'alias');mkdirSync(actual);symlinkSync(actual,alias);const a=await f.add(join(alias,'new','project')),b=await f.add(join(actual,'new','project'));assert.equal(a.statusCode,200,a.body);assert.equal(b.json().id,a.json().id);assert.equal(a.json().path,join(actual,'new','project'));assert(lstatSync(alias).isSymbolicLink());}finally{await f.close();}
});
test('a file at the destination or in a parent rejects creation without a workspace record or overwritten bytes',async()=>{
 const f=await fixture();try{const file=join(f.dir,'occupied');writeFileSync(file,'KEEP');const before=f.counts();for(const path of [file,join(file,'child')]){const r=await f.add(path);assert.equal(r.statusCode,400,r.body);assert.match(r.json().error,/文件/);assert.equal(readFileSync(file,'utf8'),'KEEP');assert.deepEqual(f.counts(),before);}}finally{await f.close();}
});
test('broken symlinks are not replaced or silently repaired',async()=>{
 const f=await fixture();try{const missing=join(f.dir,'missing-target'),link=join(f.dir,'broken');symlinkSync(missing,link);const before=f.counts();for(const path of [link,join(link,'child')]){const r=await f.add(path);assert.equal(r.statusCode,400,r.body);assert(lstatSync(link).isSymbolicLink());assert(!existsSync(missing));assert.deepEqual(f.counts(),before);}}finally{await f.close();}
});
test('looping symlinks report their cause and do not register a phantom workspace',async()=>{
 const f=await fixture();try{const link=join(f.dir,'loop');symlinkSync(link,link);const before=f.counts(),r=await f.add(link);assert.equal(r.statusCode,400,r.body);assert.match(r.json().error,/循环符号链接/);assert.deepEqual(f.counts(),before);}finally{await f.close();}
});
test('invalid name, relative path and control characters are rejected before creating any directories',async()=>{
 const f=await fixture();try{const missing=join(f.dir,'never-created'),before=f.counts();for(const [path,name] of [[missing,'  '],['relative-project','Name'],[missing+'\n','Name'],[missing+'\0','Name']]){const r=await f.add(path,name);assert.equal(r.statusCode,400,r.body);assert(!existsSync(missing));assert.deepEqual(f.counts(),before);}}finally{await f.close();}
});
test('unauthenticated or cross-origin requests cannot create a directory',async()=>{
 const f=await fixture();try{const path=join(f.dir,'unauthorized'),before=f.counts();for(const headers of [{origin:f.headers.origin},{...f.headers,origin:'https://untrusted.invalid'}]){const r=await f.app.inject({method:'POST',url:'/api/workspaces',headers,payload:{name:'No',path}});assert([401,403].includes(r.statusCode),r.body);assert(!existsSync(path));assert.deepEqual(f.counts(),before);}}finally{await f.close();}
});
test('missing parent write permission is an explicit 403 and leaves no workspace record',{skip:process.getuid?.()===0},async()=>{
 const f=await fixture(),locked=join(f.dir,'locked');try{mkdirSync(locked);chmodSync(locked,0o500);const before=f.counts(),path=join(locked,'new','project'),r=await f.add(path);assert.equal(r.statusCode,403,r.body);assert.match(r.json().error,/权限/);assert(!existsSync(path));assert.deepEqual(f.counts(),before);}finally{chmodSync(locked,0o700);await f.close();}
});
test('an unreadable existing directory reports permissions and a readable read-only directory remains usable',{skip:process.getuid?.()===0},async()=>{
 const f=await fixture(),path=join(f.dir,'readonly');try{mkdirSync(path);chmodSync(path,0);const before=f.counts(),r=await f.add(path);assert.equal(r.statusCode,403,r.body);assert.match(r.json().error,/权限/);assert.deepEqual(f.counts(),before);chmodSync(path,0o500);const ok=await f.add(path);assert.equal(ok.statusCode,200,ok.body);assert.equal(statSync(path).mode&0o777,0o500);}finally{chmodSync(path,0o700);await f.close();}
});
test('new directory is a shared usable workspace for Pi, Claude and Antigravity without executing a task',async()=>{
 const f=await fixture();try{const r=await f.add(join(f.dir,'all-engines'));assert.equal(r.statusCode,200,r.body);const workspace_id=r.json().id;
 const pi=await f.app.inject({method:'POST',url:'/api/sessions',headers:f.headers,payload:{id:randomUUID(),workspace_id}});assert.equal(pi.statusCode,200,pi.body);
 const profile=f.claudeChats.connections.save({name:'Fixture',baseUrl:'https://fixture.invalid',apiKey:'synthetic-only'});
 const claude=f.claudeChats.create({id:randomUUID(),workspace_id,profile_id:profile.id});
 const agy=f.agyChats.create({id:randomUUID(),workspace_id});assert.equal(pi.json().workspace_id,workspace_id);assert.equal(claude.workspace_id,workspace_id);assert.equal(agy.workspace_id,workspace_id);
 for(const table of ['runs','claude_chat_runs','agy_chat_runs'])assert.equal(f.store.one<any>('SELECT count(*) n FROM '+table).n,0);
 }finally{await f.close();}
});
test('removal of an automatically created workspace preserves its directory and files',async()=>{
 const f=await fixture();try{const path=join(f.dir,'keep-after-removal'),r=await f.add(path);assert.equal(r.statusCode,200,r.body);writeFileSync(join(path,'owner.txt'),'KEEP AFTER REMOVAL');const id=r.json().id,preview=await f.workspaceManagement.preview(id);await f.workspaceManagement.remove(id,{operation_id:randomUUID(),confirmed:true,expected_revision:preview.revision,delete_sessions:false});assert.equal(f.store.workspace(id),undefined);assert.equal(readFileSync(join(path,'owner.txt'),'utf8'),'KEEP AFTER REMOVAL');}finally{await f.close();}
});
