// Installed original Claude CLI + official SDK + deterministic loopback Messages server.
// User profiles, existing native sessions and the production host are untouched.
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createApp} from '../server/app.js';import {ClaudeSdkDriver} from '../server/claude-chat-driver.js';import {textIn} from '../shared/claude-chat.js';
const dir=mkdtempSync(join(tmpdir(),'pa-chat-native-')),configDir=join(dir,'native-config');mkdirSync(configDir);const file=join(dir,'daily','native-witness.txt');
const requests:{path:string;model?:string;key:boolean;messages?:any[]}[]=[],events:any[]=[];
let counter=0;
const upstream=createServer(async(req,res)=>{
 const parts:Buffer[]=[];for await(const c of req)parts.push(Buffer.from(c));let b:any={};try{b=JSON.parse(Buffer.concat(parts).toString());}catch{}
 const record={path:req.url||'',model:b.model,key:req.headers['x-api-key']==='dummy-chat-key',messages:b.messages};requests.push(record);
 if(req.url?.includes('count_tokens')){res.writeHead(200,{'content-type':'application/json'});res.end('{"input_tokens":100}');return;}
 if(!req.url?.includes('/messages')){res.writeHead(200,{'content-type':'application/json'});res.end('{}');return;}
 const messages=b.messages||[],all=JSON.stringify(messages),last=messages.at(-1),hasWrite=all.includes('cc-write-1'),hasAsk=all.includes('cc-ask-1');
 const resumed=messages.some((m:any)=>JSON.stringify(m.content).includes('CC_SECOND_ROUND'));
 let content:any[],reason='end_turn';
 if(resumed)content=[{type:'text',text:'CHAT_RESUME_OK'}];
 else if(!hasWrite){content=[{type:'text',text:'我先完成一次隔离文件操作。'},{type:'tool_use',id:'cc-write-1',name:'Write',input:{file_path:file,content:'EXACTLY_ONCE'}}];reason='tool_use';}
 else if(!hasAsk){content=[{type:'tool_use',id:'cc-ask-1',name:'AskUserQuestion',input:{questions:[{question:'你希望哪种界面？',header:'界面',options:[{label:'聊天界面',description:'直接输入和点选'},{label:'终端界面',description:'原生字符终端'}],multiSelect:false}]}}];reason='tool_use';}
 else content=[{type:'text',text:'CHAT_NATIVE_OK\n\n已完成隔离测试。'},{type:'text',text:'\n选择已保留。'}];
 const id='msg_chat_'+(++counter),usage={input_tokens:200,output_tokens:32};
 if(!b.stream){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id,type:'message',role:'assistant',model:b.model,content,stop_reason:reason,stop_sequence:null,usage}));return;}
 res.writeHead(200,{'content-type':'text/event-stream'});const send=(type:string,value:any)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...value})+'\n\n');
 send('message_start',{message:{id,type:'message',role:'assistant',model:b.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:200,output_tokens:0}}});
 for(let i=0;i<content.length;i++){const c=content[i];send('content_block_start',{index:i,content_block:c.type==='text'?{type:'text',text:''}:{type:'tool_use',id:c.id,name:c.name,input:{}}});if(c.type==='text'){for(const text of c.text.match(/.{1,5}|\n/g)||[])send('content_block_delta',{index:i,delta:{type:'text_delta',text}});}else send('content_block_delta',{index:i,delta:{type:'input_json_delta',partial_json:JSON.stringify(c.input)}});send('content_block_stop',{index:i});}
 send('message_delta',{delta:{stop_reason:reason,stop_sequence:null},usage:{output_tokens:32}});send('message_stop',{});res.end();
});
await new Promise<void>(r=>upstream.listen(0,'127.0.0.1',r));const port=(upstream.address() as any).port;
const ctx=await createApp({dataDir:dir,port:4432},undefined,v=>new ClaudeSdkDriver({...v,onMessage:m=>{events.push({type:m.type,subtype:m.subtype,event:m.event?.type,uuid:m.uuid,messageId:m.message?.id,contentTypes:m.message?.content?.map?.((b:any)=>b.type)});v.onMessage(m);}},{env:{...process.env,CLAUDE_CONFIG_DIR:configDir,ANTHROPIC_BASE_URL:`http://127.0.0.1:${port}`,ANTHROPIC_API_KEY:'dummy-chat-key',ANTHROPIC_AUTH_TOKEN:'',CLAUDE_CODE_OAUTH_TOKEN:'',DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'},settingSources:[],permissionMode:'default',settings:{permissions:{ask:['Write','AskUserQuestion']}},model:'claude-sonnet-4-6',tools:['Read','Write','AskUserQuestion']}));await ctx.app.ready();
const profile=ctx.claudeChats.connections.save({name:'Loopback fixture',baseUrl:`http://127.0.0.1:${port}`,apiKey:'dummy-chat-key',model:'claude-sonnet-4-6'});
const session=ctx.claudeChats.create({id:randomUUID(),workspace_id:ctx.store.workspaces()[0].id,profile_id:profile.id});const evidence=join(ctx.config.root,'docs/evidence/claude-chat-20260926');mkdirSync(evidence,{recursive:true});const checks:string[]=[];
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(check:()=>boolean,label:string,timeout=40000){const end=Date.now()+timeout;while(!check()){if(Date.now()>end)throw Error(label+' timeout '+JSON.stringify({run:ctx.claudeChats.snapshot(session.id).run,last:events.slice(-12)}));await pause(50);}}
try{
 const runtime=await ctx.claudeChats.ensure(session.id);assert.ok(runtime.view.metadata.commands.length);assert.ok(runtime.view.metadata.models.length);assert.equal(requests.filter(r=>r.path.includes('/messages')).length,0);checks.push('installed Claude initializes structured command/model metadata without a model prompt');
 const op={operation_id:randomUUID(),message:'CC_TOOL_ROUND 请完成隔离测试'};await ctx.claudeChats.send(session.id,op);
 await until(()=>ctx.claudeChats.snapshot(session.id).approvals.some(a=>a.state==='pending'),'write approval');let a=ctx.claudeChats.snapshot(session.id).approvals.find(a=>a.state==='pending')!;assert.equal(a.tool,'Write');assert.equal(existsSync(file),false);assert.equal(ctx.claudeChats.snapshot(session.id).run?.state,'waiting');
 await ctx.claudeChats.answer(session.id,{operation_id:randomUUID(),request_id:a.id,allow:true});checks.push('real native Write waits for explicit custom-UI approval before touching the fixture file');
 await until(()=>ctx.claudeChats.snapshot(session.id).approvals.some(a=>a.state==='pending'&&a.kind==='question'),'question approval');a=ctx.claudeChats.snapshot(session.id).approvals.find(a=>a.state==='pending')!;
 await ctx.claudeChats.answer(session.id,{operation_id:randomUUID(),request_id:a.id,allow:true,answers:{'你希望哪种界面？':'聊天界面'}});await until(()=>ctx.claudeChats.snapshot(session.id).run?.state==='completed','final result');
 let snap=ctx.claudeChats.snapshot(session.id);assert.equal(readFileSync(file,'utf8'),'EXACTLY_ONCE');const answer=snap.messages.filter(m=>m.role==='assistant').map(m=>textIn(m.blocks)).join('\n');assert.equal((answer.match(/CHAT_NATIVE_OK/g)||[]).length,1,answer);assert.equal((answer.match(/已完成隔离测试/g)||[]).length,1,answer);assert.ok(snap.messages.flatMap(m=>m.blocks).some(b=>b.type==='tool'&&b.id==='cc-write-1'&&b.output));checks.push('native question callback, real tool result and streamed multi-block response arrive once without ANSI parsing');
 const id=snap.session.native_id,count=requests.filter(r=>r.path.includes('/messages')).length;assert.ok(id);await ctx.claudeChats.send(session.id,op);assert.equal(requests.filter(r=>r.path.includes('/messages')).length,count);checks.push('lost HTTP receipt retry returns original run and does not repeat native work');
 await ctx.claudeChats.release(session.id,runtime);await ctx.claudeChats.send(session.id,{operation_id:randomUUID(),message:'CC_SECOND_ROUND 只回答已恢复'});await until(()=>ctx.claudeChats.snapshot(session.id).run?.state==='completed','resume');snap=ctx.claudeChats.snapshot(session.id);assert.equal(snap.session.native_id,id);const actual=requests.filter(r=>r.path.includes('/messages')).at(-1)!;assert.match(JSON.stringify(actual.messages),/CHAT_NATIVE_OK/);assert.match(JSON.stringify(actual.messages),/聊天界面/);assert.ok(snap.messages.some(m=>textIn(m.blocks).includes('CHAT_RESUME_OK')));checks.push('closing idle SDK worker and resuming uses exact native conversation with prior tool evidence');
 writeFileSync(join(evidence,'native.json'),JSON.stringify({status:'passed',checks,modelRequests:requests.filter(r=>r.path.includes('/messages')).length,scope:'Official SDK 0.3.223 controlling installed Claude 2.1.223, real temporary file Write and user-question callback; deterministic loopback upstream, not external model.'},null,2)+'\n');console.log('CLAUDE_CHAT_NATIVE',JSON.stringify({status:'passed',checks:checks.length}));
}catch(e){writeFileSync(join(evidence,'native-debug.json'),JSON.stringify({events,run:ctx.claudeChats.snapshot(session.id).run,messages:ctx.claudeChats.snapshot(session.id).messages},null,2));throw e;}
finally{await ctx.app.close();upstream.closeAllConnections();await new Promise<void>(r=>upstream.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
