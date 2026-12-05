import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,mkdirSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createServer} from 'node:http';import {randomUUID} from 'node:crypto';
import {ClaudeConnections,launchSettings} from '../server/claude-connections.js';import {loadConfig,atomicJson} from '../server/config.js';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import {FakeChatDriver} from './claude-chat-helper.js';
import {fixture} from './helpers.js';
function config(){const dir=mkdtempSync(join(tmpdir(),'pa-profiles-'));return {dir,c:loadConfig({dataDir:dir}),clean(){rmSync(dir,{recursive:true,force:true});}};}
test('managed profile list never supplies a hidden local route or an implicit default',()=>{const f=config();try{const p=new ClaudeConnections(f.c);assert.deepEqual(p.list(),[]);assert.equal(p.defaultId(),'');assert.throws(()=>p.get('local'),/停用/);const saved=p.save({name:'editable',baseUrl:'https://example.invalid',apiKey:'private-fixture-key',model:'fixture'});assert.equal(p.defaultId(),'');assert.ok(!JSON.stringify(p.list()).includes('private-fixture-key'));p.setDefault(saved.id);assert.equal(new ClaudeConnections(f.c).defaultId(),saved.id);p.save({id:saved.id,name:'renamed',baseUrl:'https://example.invalid',model:'second'});assert.equal(p.get(saved.id).apiKey,'private-fixture-key');assert.equal(p.defaultId(),saved.id);}finally{f.clean();}});
test('legacy saved gateways migrate without importing global machine settings',()=>{const f=config();try{mkdirSync(join(f.dir,'claude-terminal'));atomicJson(join(f.dir,'claude-terminal/connections.json'),[{id:'00000000-0000-4000-8000-000000000001',name:'existing',kind:'gateway',baseUrl:'https://example.invalid',apiKey:'fixture'},{id:'local',kind:'local',baseUrl:'https://should-not-be-used.invalid'}]);const c=new ClaudeConnections(f.c);assert.equal(c.list().length,1);assert.equal(c.defaultId(),'');assert.equal(c.list()[0].protocol,'anthropic');assert.ok(c.path.endsWith('claude/connections.json'));}finally{f.clean();}});
test('Pi Luna import is idempotent and editable; credentials remain host-side and Pi defaults stay unchanged',()=>{const f=config();try{const source=join(f.c.agentDir,'models.json');atomicJson(source,{providers:{luna:{api:'openai-completions',baseUrl:'https://luna.invalid/v1',apiKey:'dummy-luna-key',models:[{id:'gpt-6-luna'}]}}});const before=readFileSync(source);const c=new ClaudeConnections(f.c),p=c.importFromPi('luna',true);assert.equal(p.protocol,'anthropic');assert.equal(p.model,'gpt-6-luna');assert.equal(c.get(p.id).apiKey,'dummy-luna-key');assert.equal(c.importFromPi('luna').id,p.id);assert.equal(c.defaultId(),p.id);assert.ok(!JSON.stringify(c.list()).includes('dummy-luna-key'));c.save({id:p.id,name:'luna custom',baseUrl:p.baseUrl,apiKey:'replacement-key',model:'gpt-6-luna'});assert.equal(c.get(p.id).sourceProvider,undefined);assert.equal(c.get(p.id).apiKey,'replacement-key');assert.deepEqual(readFileSync(source),before);}finally{f.clean();}});
test('native launch explicitly overrides base URL, credentials and inherited model mappings',()=>{const f=config();try{const c=new ClaudeConnections(f.c),p=c.save({name:'test',baseUrl:'https://example.invalid/v1',apiKey:'fixture-secret',model:'configured-model'}),settings=launchSettings(c.get(p.id),'selected-model');assert.equal(settings.model,'selected-model');assert.equal(settings.env.ANTHROPIC_MODEL,'selected-model');assert.equal(settings.env.ANTHROPIC_BASE_URL,'https://example.invalid');assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN,'');assert.equal(settings.env.CLAUDE_CODE_OAUTH_TOKEN,'');assert.equal(settings.env.ANTHROPIC_CUSTOM_HEADERS,'');assert.equal(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL,'selected-model');assert.equal(settings.env.ANTHROPIC_API_KEY,'fixture-secret');}finally{f.clean();}});
test('terminal HTTP and WebSocket execution endpoints are gone; old bookmark redirects to chat',async()=>{const f=await fixture();try{for(const path of ['/api/claude/sessions','/api/claude/sessions/anything/terminal','/api/claude/capabilities']){const r=await f.app.inject({url:path,headers:f.headers});assert.equal(r.statusCode,404,path);}const r=await f.app.inject('/claude/terminal');assert.equal(r.statusCode,308);assert.equal(r.headers.location,'/claude');assert.equal((f as any).claudeTerminals,undefined);assert.equal(f.store.one("SELECT name FROM sqlite_master WHERE name='claude_terminals'"),undefined);}finally{await f.close();}});
test('non-native connection cannot quietly create a protocol bridge',()=>{const f=config();try{const p=new ClaudeConnections(f.c);assert.throws(()=>p.save({name:'old bridge',baseUrl:'https://example.invalid',apiKey:'dummy',protocol:'openai-completions'}));const saved=p.save({name:'native',baseUrl:'https://example.invalid/v1',apiKey:'dummy',authMode:'bearer'});assert.equal(saved.protocol,'anthropic');const settings=launchSettings(p.get(saved.id));assert.equal(settings.env.ANTHROPIC_BASE_URL,'https://example.invalid');assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN,'dummy');assert.equal(settings.env.ANTHROPIC_API_KEY,'');}finally{f.clean();}});
test('deleting referenced or default Claude profile keeps idle history intact, advances default, blocks active runs, and allows switching to remaining profile',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pa-claude-profile-del-')),drivers:FakeChatDriver[]=[];
 const ctx=await createApp({dataDir:dir,port:4439},undefined,v=>{const d=new FakeChatDriver(v);drivers.push(d);return d;});
 await ctx.app.ready();
 try{
  const pair=newPairCode(ctx.store,ctx.config),paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4439'},payload:{code:pair.code}});
  const headers={origin:'http://127.0.0.1:4439',cookie:paired.cookies[0].name+'='+paired.cookies[0].value};
  const primary=ctx.claudeChats.connections.save({name:'Primary',baseUrl:'https://primary.invalid',apiKey:'key-1',model:'sonnet'});
  const backup=ctx.claudeChats.connections.save({name:'Backup',baseUrl:'https://backup.invalid',apiKey:'key-2',model:'opus'});
  ctx.claudeChats.connections.setDefault(primary.id);
  const ws=ctx.store.workspaces()[0].id;
  const session=ctx.claudeChats.create({id:randomUUID(),workspace_id:ws,profile_id:primary.id,title:'Keep Claude Chat'});
  // Start an active run: profile deletion must be blocked while running.
  const sent=await ctx.app.inject({method:'POST',url:`/api/claude-chat/${session.id}/send`,headers,payload:{operation_id:randomUUID(),message:'hello'}});
  assert.equal(sent.statusCode,200,sent.body);
  assert.equal((await ctx.app.inject({method:'DELETE',url:`/api/claude/profiles/${primary.id}`,headers})).statusCode,409);
  // Finish the run: idle warm worker is closed on profile deletion, default advances to backup, and session row stays intact.
  drivers[0].emit({type:'result',subtype:'success',is_error:false,result:'ok'});
  const del=await ctx.app.inject({method:'DELETE',url:`/api/claude/profiles/${primary.id}`,headers});
  assert.equal(del.statusCode,200,del.body);
  assert.equal(drivers[0].closed,true);
  assert.equal(ctx.claudeChats.connections.defaultId(),backup.id);
  assert.equal(ctx.claudeChats.row(session.id).profile_id,primary.id);
  assert.equal(ctx.claudeChats.row(session.id).profile_name,'Primary');
  // Snapshot and metadata both return 200 without starting a doomed worker; sending before re-selecting is blocked with 409.
  assert.equal((await ctx.app.inject({url:`/api/claude-chat/${session.id}/snapshot`,headers})).statusCode,200);
  assert.equal((await ctx.app.inject({url:`/api/claude-chat/${session.id}/metadata`,headers})).statusCode,200);
  assert.equal(drivers.length,1);
  assert.equal((await ctx.app.inject({method:'POST',url:`/api/claude-chat/${session.id}/send`,headers,payload:{operation_id:randomUUID(),message:'again'}})).statusCode,409);
  // Switching the session to backup succeeds and preserves native_id continuity.
  const cur=ctx.claudeChats.row(session.id);
  const sw=await ctx.app.inject({method:'POST',url:`/api/claude-chat/${session.id}/settings`,headers,payload:{operation_id:randomUUID(),revision:cur.revision,profile_id:backup.id}});
  assert.equal(sw.statusCode,200,sw.body);
  assert.equal(ctx.claudeChats.row(session.id).profile_id,backup.id);
  assert.equal(ctx.claudeChats.row(session.id).native_id,cur.native_id);
 }finally{await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
});
test('deleting an imported Pi upstream marks the linked Claude connection key unavailable without exposing or copying deleted secrets',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pa-claude-pi-source-')),drivers:FakeChatDriver[]=[];
 const ctx=await createApp({dataDir:dir,port:4440},undefined,v=>{const d=new FakeChatDriver(v);drivers.push(d);return d;});
 await ctx.app.ready();
 try{
  const pair=newPairCode(ctx.store,ctx.config),paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4440'},payload:{code:pair.code}});
  const headers={origin:'http://127.0.0.1:4440',cookie:paired.cookies[0].name+'='+paired.cookies[0].value};
  await ctx.app.inject({method:'POST',url:'/api/config/provider',headers,payload:{name:'shared',baseUrl:'https://shared.invalid/v1',api:'openai-completions',apiKey:'shared-secret',models:[{id:'m1',reasoning:false,defaultThinking:'off'}],makeDefault:true}});
  const imported=ctx.claudeChats.connections.importFromPi('shared',true);
  assert.equal(imported.hasKey,true);
  const s=ctx.claudeChats.create({id:randomUUID(),workspace_id:ctx.store.workspaces()[0].id,profile_id:imported.id});
  await ctx.claudeChats.ensure(s.id);assert.equal(drivers[0].alive,true);
  const removed=await ctx.app.inject({method:'DELETE',url:'/api/config/providers/shared',headers});
  assert.equal(removed.statusCode,200,removed.body);
  await new Promise(r=>setTimeout(r,30));
  assert.equal(ctx.claudeChats.connections.list()[0].hasKey,false);
  assert.equal(drivers[0].closed,true);
  assert.equal((await ctx.app.inject({url:`/api/claude-chat/${s.id}/metadata`,headers})).statusCode,200);
 }finally{await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
});
