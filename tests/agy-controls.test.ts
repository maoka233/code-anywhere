import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,rmSync,realpathSync,symlinkSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import type {Config} from '../server/config.js';
import {FakeAgyDriver} from './agy-helper.js';
import {agyLaunchArguments,parseAgyModels} from '../server/agy-driver.js';
import {AgyDocuments,KEEP_SECRET,maskSecrets,restoreSecrets} from '../server/agy-control-files.js';
import {AgyControls,queryArguments,runNativeControl,type NativeControlRunner} from '../server/agy-controls.js';
import {agySessionPaths,agyBusyPaths} from '../server/agy-workspace.js';
import {parseAgyUiCommand,defaultAgyLaunch,agyLaunchSchema} from '../shared/agy-controls.js';
async function fixture(){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-controls-'))),project=join(dir,'project'),home=join(dir,'home');mkdirSync(project);mkdirSync(home);const drivers:FakeAgyDriver[]=[];
 const config={dataDir:join(dir,'data'),port:4439,agyHome:home,agyExecutable:process.execPath} as Partial<Config>;
 const ctx=await createApp(config,undefined,undefined,c=>{const d=new FakeAgyDriver(c);drivers.push(d);return d;});await ctx.app.ready();
 const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'Control fixture',project,Date.now());const session=ctx.agyChats.create({id:randomUUID(),workspace_id:wid});
 const pair=newPairCode(ctx.store,ctx.config),response=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4439'},payload:{code:pair.code}}),headers={origin:'http://127.0.0.1:4439',cookie:response.cookies[0].name+'='+response.cookies[0].value};
 const calls:string[][]=[];const runner:NativeControlRunner=async(_exe,args)=>{calls.push(args);return {stdout:'{"items":[]}',stderr:'',code:0,interrupted:false,authenticationRequired:false};};
 const controls=new AgyControls(ctx.agyChats,runner),documents=controls.documents(session.id);
 return {...ctx,dir,project,home,wid,session,drivers,headers,controls,documents,calls,async cleanup(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}
const task=(message='control fixture')=>({operation_id:randomUUID(),message});

test('agy command palette separates navigation/settings from unsupported native controls',()=>{
 assert.deepEqual(parseAgyUiCommand('/tasks'),{kind:'panel',panel:'tasks'});assert.deepEqual(parseAgyUiCommand('/plan'),{kind:'setting',key:'mode',value:'plan'});
 assert.deepEqual(parseAgyUiCommand('/model gemini-example'),{kind:'setting',key:'model',value:'gemini-example'});assert.equal(parseAgyUiCommand('normal task'),null);
 assert.equal(parseAgyUiCommand('/rewind')?.kind,'history');assert.equal(parseAgyUiCommand('/model foo\n; touch file')?.kind,'setting');
 assert.deepEqual(queryArguments('models'),['models']);assert.deepEqual(queryArguments('permissions'),['-p','/permissions','--output-format','json']);assert.throws(()=>queryArguments('arbitrary prompt' as any));
});
test('agy launch flags are separate argv and structured output requires object schema',()=>{
 const session={native_id:'native-fixed',model:'example',effort:'high',permission_mode:'native',launch:{mode:'plan',agent:'review',sandbox:true,directories:['/project with spaces'],schema:'{"type":"object","properties":{}}'}} as any;
 const args=agyLaunchArguments(session);assert(args.includes('--mode'));assert.equal(args[args.indexOf('--conversation')+1],'native-fixed');assert.equal(args[args.indexOf('--add-dir')+1],'/project with spaces');assert(args.includes('--sandbox'));assert(!args.includes('--dangerously-skip-permissions'));
 assert.throws(()=>agyLaunchSchema.parse({...defaultAgyLaunch(),schema:'{"type":"string"}'}));assert.throws(()=>agyLaunchSchema.parse({...defaultAgyLaunch(),schema:'broken'}));
 assert.deepEqual(parseAgyModels('{"models":[{"id":"m1","displayName":"Model 1"}]}'),[{value:'m1',label:'Model 1'}]);
});
test('native configuration catalogue/read never starts a native model or creates files',async()=>{const f=await fixture();try{
 const catalog=f.controls.catalog(f.session.id);assert(catalog.documents.some(d=>d.path==='.agents/mcp_config.json'));assert(catalog.documents.some(d=>d.scope==='cli'&&d.path==='settings.json'));
 const view=f.documents.read('workspace','.agents/mcp_config.json');assert.equal(view.revision,'missing');assert.equal(view.content,'{}\n');assert.equal(f.drivers.length,0);assert.equal(f.calls.length,0);assert.equal(existsSync(join(f.project,'.agents')),false);
}finally{await f.cleanup();}});
test('native config saves preserve masked credentials, unknown fields and optimistic revision',async()=>{const f=await fixture();try{
 mkdirSync(join(f.project,'.agents'));const path=join(f.project,'.agents/mcp_config.json'),old={future:{keep:true},mcpServers:{test:{serverUrl:'https://example.invalid/mcp',headers:{Authorization:'Bearer fixture-secret-value'},env:{CUSTOM_AUTH:'opaque-value'},futureFlag:7}}};writeFileSync(path,JSON.stringify(old));
 const view=f.documents.read('workspace','.agents/mcp_config.json');assert.equal(view.secretsMasked,true);assert(!view.content.includes('fixture-secret-value'));assert(!view.content.includes('opaque-value'));
 const edited=JSON.parse(view.content);edited.mcpServers.test.disabled=true;const saved=f.documents.save('workspace',view.path,JSON.stringify(edited),view.revision),actual=JSON.parse(readFileSync(path,'utf8'));
 assert.deepEqual(actual.future,old.future);assert.equal(actual.mcpServers.test.headers.Authorization,old.mcpServers.test.headers.Authorization);assert.equal(actual.mcpServers.test.env.CUSTOM_AUTH,'opaque-value');assert.equal(actual.mcpServers.test.disabled,true);assert.equal(actual.mcpServers.test.futureFlag,7);
 assert.notEqual(saved.revision,view.revision);assert.throws(()=>f.documents.save('workspace',view.path,'{}',view.revision),/其他操作修改/);assert(readdirSync(join(f.config.dataDir,'backups/agy-config')).length>0);
 assert.throws(()=>restoreSecrets({apiKey:KEEP_SECRET},{}));assert.equal((maskSecrets({headers:{unusual:'secret'}}) as any).headers.unusual,KEEP_SECRET);
}finally{await f.cleanup();}});
test('native document editor rejects traversal, unrelated files and symlink write targets',async()=>{const f=await fixture();try{
 for(const name of ['../x','.agents/../../x','.agents//rules/a.md','.ssh/id_rsa','/etc/passwd'])assert.throws(()=>f.documents.read('workspace',name));
 mkdirSync(join(f.project,'.agents'));const outside=join(f.dir,'outside.json');writeFileSync(outside,'{}');symlinkSync(outside,join(f.project,'.agents/mcp_config.json'));assert.throws(()=>f.documents.read('workspace','.agents/mcp_config.json'),/符号链接/);assert.equal(readFileSync(outside,'utf8'),'{}');
}finally{await f.cleanup();}});
test('reserved phone hook and invalid MCP/frontmatter edits cannot corrupt native files',async()=>{const f=await fixture();try{
 const hooks=f.documents.path('shared','hooks.json');mkdirSync(join(f.home,'.gemini/config'),{recursive:true});writeFileSync(hooks,JSON.stringify({'pi-anywhere-agy':{enabled:true},other:{enabled:true}}));const view=f.documents.read('shared','hooks.json');assert.throws(()=>f.documents.save('shared','hooks.json','{}',view.revision),/手机确认桥接/);
 const data=JSON.parse(view.content);data.other.enabled=false;f.documents.save('shared','hooks.json',json(data),view.revision);assert.equal(JSON.parse(readFileSync(hooks,'utf8')).other.enabled,false);
}finally{await f.cleanup();}});
function json(value:unknown){return JSON.stringify(value);}
test('control subprocess cancels stdout auth prompts and terminates bounded non-agent commands',async()=>{
 const auth=await runNativeControl(process.execPath,['-e','process.stdout.write("Authentication required. Please visit the URL to log in\\n");setInterval(()=>{},1000)'],tmpdir(),2000);assert.equal(auth.authenticationRequired,true);assert.equal(auth.interrupted,true);
 const timed=await runNativeControl(process.execPath,['-e','setInterval(()=>{},1000)'],tmpdir(),50);assert.equal(timed.interrupted,true);
 const ok=await runNativeControl(process.execPath,['-e','console.log(JSON.stringify({items:[]}))'],tmpdir(),2000);assert.equal(ok.code,0);assert.equal(ok.interrupted,false);
});
test('valid native skills and permission rules are saved without replacing other settings',async()=>{const f=await fixture();try{
 const skill=f.documents.save('workspace','.agents/skills/review/SKILL.md','---\nname: review\ndescription: Test skill.\n---\n\nReview the code.\n','missing');assert(skill.exists);
 assert.throws(()=>f.documents.save('workspace','.agents/rules/no-header.md','no frontmatter','missing'),/frontmatter/);
 assert.throws(()=>f.documents.save('workspace','.agents/mcp_config.json','{"mcpServers":{"bad":{"args":[]}}}','missing'),/缺少/);
 const settings=f.documents.save('cli','settings.json','{"future":42,"permissions":{"allow":["command(git)"],"deny":["read(**/.env)"]}}','missing');assert(settings.exists);
 assert.throws(()=>f.documents.save('cli','settings.json','{"permissions":{"allow":["not a rule"]}}',settings.revision),/action/);
}finally{await f.cleanup();}});
test('native control routes preserve authentication and do not accept arbitrary prompt commands',async()=>{const f=await fixture();try{
 const base='/api/agy-chat/'+f.session.id;assert.equal((await f.app.inject(base+'/functions')).statusCode,401);
 assert.equal((await f.app.inject({url:base+'/functions',headers:f.headers})).statusCode,200);
 assert.equal((await f.app.inject({method:'POST',url:base+'/native-query',headers:f.headers,payload:{query:'execute rm'}})).statusCode,400);
 const result=await f.app.inject({method:'PUT',url:base+'/config-file',headers:{...f.headers,origin:'https://unrelated.invalid'},payload:{operation_id:randomUUID(),scope:'workspace',path:'AGENTS.md',content:'fixture',revision:'missing',confirmed:true}});assert.equal(result.statusCode,403);assert.equal(f.drivers.length,0);
}finally{await f.cleanup();}});
test('native read-only queries are bounded and authentication is not mistaken for success',async()=>{const f=await fixture();try{
 const result=await f.controls.query(f.session.id,'models');assert(result.ok);assert.equal(result.agentTurnStarted,false);assert.deepEqual(f.calls[0],['models']);assert.equal(f.drivers.length,0);
 const auth=new AgyControls(f.agyChats,async()=>({stdout:'',stderr:'https://accounts.google.com/oauth?secret=fixture',code:null,interrupted:true,authenticationRequired:true}));const value=await auth.query(f.session.id,'usage');assert.equal(value.ok,false);assert.equal(value.authenticationRequired,true);assert(!JSON.stringify(value).includes('secret=fixture'));
}finally{await f.cleanup();}});
test('native config writes are idempotent and duplicate identifiers cannot change content',async()=>{const f=await fixture();try{
 const body={operation_id:randomUUID(),scope:'workspace' as const,path:'AGENTS.md',content:'Project rule\n',revision:'missing',confirmed:true as const};await f.controls.save(f.session.id,body);const again=await f.controls.save(f.session.id,body);assert.equal(again.duplicate,true);assert.equal(f.controls.operation(f.session.id,body.operation_id).state,'done');
 await assert.rejects(f.controls.save(f.session.id,{...body,content:'other'}),/其他请求/);assert.equal(readFileSync(join(f.project,'AGENTS.md'),'utf8'),'Project rule\n');assert.equal(f.drivers.length,0);
}finally{await f.cleanup();}});
test('configuration writes are blocked during active and native background work',async()=>{const f=await fixture();try{
 await f.agyChats.send(f.session.id,task());const d=f.drivers[0],body={operation_id:randomUUID(),scope:'workspace' as const,path:'AGENTS.md',content:'Must not write',revision:'missing',confirmed:true as const};
 await assert.rejects(f.controls.save(f.session.id,body),/任务/);assert.equal(existsSync(join(f.project,'AGENTS.md')),false);
 await d.ctx.onHook({kind:'Stop',conversationId:d.nativeId,fullyIdle:false},new AbortController().signal);d.result();await assert.rejects(f.controls.save(f.session.id,body),/后台/);assert.equal(d.alive,true);
}finally{await f.cleanup();}});
test('native plugin operations use argv and never replay an uncertain mutation',async()=>{const f=await fixture();try{
 const plugin=join(f.project,'plugin sample');mkdirSync(plugin);writeFileSync(join(plugin,'plugin.json'),'{"name":"test"}');const body={operation_id:randomUUID(),action:'install' as const,target:plugin,confirmed:true as const};
 await f.controls.plugin(f.session.id,body);await f.controls.plugin(f.session.id,body);assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0],['plugin','install',plugin]);
 let count=0;const uncertain=new AgyControls(f.agyChats,async()=>{count++;return {stdout:'',stderr:'timeout',code:null,interrupted:true,authenticationRequired:false};}),b={operation_id:randomUUID(),action:'disable' as const,target:'test',confirmed:true as const};
 await assert.rejects(uncertain.plugin(f.session.id,b));await assert.rejects(uncertain.plugin(f.session.id,b),/待核对/);assert.equal(count,1);assert.equal(f.drivers.length,0);
}finally{await f.cleanup();}});
test('launch settings persist without a run and extra directories participate in engine ownership',async()=>{const f=await fixture();try{
 const extra=join(f.dir,'extra');mkdirSync(extra);const updated=await f.agyChats.update(f.session.id,{revision:1,launch:{...defaultAgyLaunch(),mode:'plan',directories:[extra],sandbox:true}});assert.equal(updated.launch?.mode,'plan');assert.equal(f.drivers.length,0);assert.deepEqual(agySessionPaths(f.store,f.session.id),[f.project,extra]);
 await f.agyChats.send(f.session.id,task());assert.equal(f.drivers[0].ctx.session.launch?.sandbox,true);assert(agyBusyPaths(f.store).some(p=>p.path===extra));
 const wid=randomUUID();f.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'Extra',extra,Date.now());const other=f.agyChats.create({id:randomUUID(),workspace_id:wid});await f.agyChats.send(other.id,task());assert.equal(f.drivers.length,2);assert.throws(()=>f.agyChats.assertWorkspace(other.id),/后台任务|任务在执行/);
 f.drivers[0].result();await assert.rejects(f.agyChats.update(f.session.id,{revision:updated.revision,launch:{...updated.launch!,agent:'different'}}),/分支/);assert.equal(f.agyChats.row(f.session.id).native_id,f.drivers[0].nativeId);
}finally{await f.cleanup();}});
test('phone can approve a background tool after the foreground run has finished',async()=>{const f=await fixture();try{
 await f.agyChats.update(f.session.id,{revision:1,permission_mode:'confirm'});await f.agyChats.send(f.session.id,task());const d=f.drivers[0];await d.ctx.onHook({kind:'Stop',conversationId:d.nativeId,fullyIdle:false},new AbortController().signal);d.result();const before=f.agyChats.snapshot(f.session.id);assert.equal(before.run!.state,'completed');
 const promise=d.ctx.onHook({kind:'PreToolUse',conversationId:d.nativeId,stepIdx:99,workspacePaths:[f.project],toolCall:{name:'run_command',args:{CommandLine:'echo background'}}},new AbortController().signal);const approval=f.agyChats.snapshot(f.session.id).approvals.at(-1)!;
 assert.equal(approval.background,true);assert.equal(approval.run_id,before.run!.id);assert.equal(f.agyChats.snapshot(f.session.id).run!.state,'completed');
 await f.agyChats.answer(f.session.id,{operation_id:randomUUID(),request_id:approval.id,allow:true});assert.equal((await promise).decision,'allow');assert.equal(f.agyChats.snapshot(f.session.id).run!.state,'completed');assert.equal(d.sent.length,1);
}finally{await f.cleanup();}});
test('stopping a background approval denies it and does not claim foreground replay',async()=>{const f=await fixture();try{
 await f.agyChats.update(f.session.id,{revision:1,permission_mode:'confirm'});await f.agyChats.send(f.session.id,task());const d=f.drivers[0];await d.ctx.onHook({kind:'Stop',conversationId:d.nativeId,fullyIdle:false},new AbortController().signal);d.result();
 const decision=d.ctx.onHook({kind:'PreToolUse',conversationId:d.nativeId,stepIdx:11,toolCall:{name:'view_file',args:{}}},new AbortController().signal);await f.agyChats.stop(f.session.id,randomUUID());assert.equal((await decision).decision,'deny');assert.equal(d.sent.length,1);assert.equal(f.agyChats.snapshot(f.session.id).tasks[0].state,'cancelled');
}finally{await f.cleanup();}});
test('native checkpoints and structured output are retained as evidence not invented percentages',async()=>{const f=await fixture();try{
 await f.agyChats.send(f.session.id,task());const d=f.drivers[0],checkpoint={event:'step_update',step_update:{conversation_id:d.nativeId,step_index:7,step_type:'checkpoint',state:'DONE'}};d.emit(checkpoint);d.emit(checkpoint);d.emit({event:'result',result:{conversation_id:d.nativeId,status:'SUCCESS',response:'answer',structured_output:{ok:true}}});const snap=f.agyChats.snapshot(f.session.id);
 assert.equal(snap.metadata.checkpoints?.length,1);assert.deepEqual(snap.metadata.structuredOutput,{ok:true});assert.equal(snap.messages.filter(m=>m.role==='assistant').length,1);assert.equal((snap.metadata as any).contextPercent,undefined);
}finally{await f.cleanup();}});
test('file browser is read-only, follows selected roots and refuses escaped symlinks',async()=>{const f=await fixture();try{
 writeFileSync(join(f.project,'readme.md'),'Hello project');writeFileSync(join(f.dir,'private.txt'),'outside');symlinkSync(join(f.dir,'private.txt'),join(f.project,'escape.txt'));
 const listing=f.controls.files(f.session.id) as any;assert(listing.entries.some((x:any)=>x.name==='readme.md'));assert.equal((f.controls.files(f.session.id,'readme.md') as any).content,'Hello project');assert.throws(()=>f.controls.files(f.session.id,'escape.txt'),/不属于/);assert.equal(f.drivers.length,0);
}finally{await f.cleanup();}});
