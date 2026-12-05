import {mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync,readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';import assert from 'node:assert/strict';
// Dedicated process only. Never point SDK cleanup at the owner's Claude storage.
const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-native-session-delete-')));process.env.CLAUDE_CONFIG_DIR=join(dir,'claude');
const {createApp}=await import('../server/app.js');const {getSessionInfo,getSessionMessages}=await import('@anthropic-ai/claude-agent-sdk');
const {FakeChatDriver}=await import('../tests/claude-chat-helper.js');let launches=0;
const ctx=await createApp({dataDir:join(dir,'app'),port:4499},undefined,c=>{launches++;return new FakeChatDriver(c);});
const results:string[]=[];const pass=(name:string)=>{results.push(name);console.log('PASS',name);};
try{
 const workspace=join(dir,'workspace');mkdirSync(workspace);const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'Native deletion fixture',workspace,Date.now());
 const profile=ctx.claudeChats.connections.save({name:'Offline fixture',baseUrl:'https://fixture.invalid',apiKey:'fixture-only'});
 const id=randomUUID(),nativeId=randomUUID(),otherNative=randomUUID(),s=ctx.claudeChats.create({id,workspace_id:wid,profile_id:profile.id});
 ctx.store.exec('UPDATE claude_chats SET native_id=? WHERE id=?',nativeId,id);
 const projects=join(process.env.CLAUDE_CONFIG_DIR!,'projects',workspace.replace(/[^a-zA-Z0-9]/g,'-'));mkdirSync(projects,{recursive:true});
 const transcript=(sessionId:string,text:string)=>JSON.stringify({type:'user',uuid:randomUUID(),sessionId,parentUuid:null,isSidechain:false,cwd:workspace,version:'2.1.223',timestamp:new Date().toISOString(),message:{role:'user',content:text}})+'\n';
 const nativePath=join(projects,nativeId+'.jsonl');writeFileSync(nativePath,transcript(nativeId,'DELETE ONLY THIS OWNED TEST HISTORY'));
 const sub=join(projects,nativeId,'subagents','agent-test.jsonl');mkdirSync(join(sub,'..'),{recursive:true});writeFileSync(sub,transcript(nativeId,'test subagent'));
 const other=join(projects,otherNative+'.jsonl');writeFileSync(other,transcript(otherNative,'KEEP OTHER NATIVE SESSION'));const original=readFileSync(other,'utf8');
 const source=join(workspace,'project.txt');writeFileSync(source,'KEEP PROJECT FILE');
 const upload=join(ctx.config.dataDir,'claude-chat-uploads',id,'test.txt');mkdirSync(join(upload,'..'),{recursive:true});writeFileSync(upload,'UPLOADED COPY');ctx.store.exec('INSERT INTO claude_chat_uploads VALUES(?,?,?,?,?,?)',randomUUID(),id,upload,'test.txt','text/plain',13);
 assert.ok(await getSessionInfo(nativeId,{dir:workspace}));assert.ok((await getSessionMessages(nativeId,{dir:workspace})).length);pass('installed official SDK reads an isolated native transcript');
 const preview=await ctx.claudeChats.deletion.preview(id);assert.equal(existsSync(nativePath),true);assert.equal(existsSync(sub),true);pass('preview leaves transcript, subagent history and attachments unchanged');
 const op={operation_id:randomUUID(),confirmed:true as const,expected_revision:preview.revision};const receipt=await ctx.claudeChats.deletion.remove(id,op);
 assert.equal(receipt.cleanup?.complete,true,JSON.stringify(receipt));assert.equal(existsSync(nativePath),false);assert.equal(existsSync(sub),false);assert.equal(await getSessionInfo(nativeId,{dir:workspace}),undefined);pass('official SDK deletes the chosen main transcript and subagent directory');
 assert.equal(existsSync(upload),false);assert.equal(readFileSync(source,'utf8'),'KEEP PROJECT FILE');assert.equal(readFileSync(other,'utf8'),original);pass('exclusive uploaded copy removed; project and unrelated native history preserved');
 const again=await ctx.claudeChats.deletion.remove(id,op);assert.equal(again.duplicate,true);assert.equal(launches,0);pass('retry is idempotent and no agent or model task is started');
 console.log(JSON.stringify({status:'passed',checks:results,nativeSdk:'0.3.223',scope:'Real installed SDK with synthetic native files in isolated CLAUDE_CONFIG_DIR; no user session deletion, no external model request'}));
}finally{await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
