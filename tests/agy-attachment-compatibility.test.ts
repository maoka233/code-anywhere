import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,symlinkSync,unlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Config} from '../server/config.js';
import {createApp} from '../server/app.js';
import {newPairCode} from '../server/auth.js';
import {FakeAgyDriver} from './agy-helper.js';
import {toolSummary} from '../shared/tool-summary.js';
import {
  AgyAttachmentCompatibility,AgyAttachmentExecutableChanged,AGY_ATTACHMENT_CONTRACT,
  AGY_ATTACHMENT_REQUIRED_CHECKS,identifyAgyAttachment,assertAgyAttachmentIdentity,validAgyAttachmentProof,
} from '../server/agy-attachment-compatibility.js';

const options={skip:process.platform==='win32',timeout:15000};
const proof=()=>({
  checks:[...AGY_ATTACHMENT_REQUIRED_CHECKS],
  simulatedModelRequests:5,fatalTurnModelRequests:0,
});
function executableSource(version:string,build='A'){
  return '#!'+process.execPath+'\nif(process.argv[2]!=="--version")process.exit(91);\nprocess.stdout.write('+JSON.stringify(version+'\n')+');\n// build '+build+'\n';
}
function fixture(t:TestContext,version='1.5.16'){
  const dir=mkdtempSync(join(tmpdir(),'pa-agy-att-compat-')),dataDir=join(dir,'data'),scripts=join(dir,'scripts');
  mkdirSync(dataDir);mkdirSync(scripts);
  const executable=join(dir,'agy'),hook=join(scripts,'agy-media-hook.mjs');
  writeFileSync(executable,executableSource(version),{mode:0o700});writeFileSync(hook,'// fixture media hook A\n');
  const config:Config={root:dir,dataDir,port:0,host:'127.0.0.1',publicOrigin:'',agentDir:join(dataDir,'agent'),defaultProvider:'',defaultModel:'',defaultThinking:'off',maxActive:1,idleMs:1000,piCli:join(dir,'unused-pi-cli')};
  const certificates=()=>{const cache=join(dataDir,'agy-attachment-compatibility');return existsSync(cache)?readdirSync(cache).filter(name=>name.endsWith('.json')).map(name=>join(cache,name)):[];};
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,dataDir,scripts,executable,hook,config,certificates};
}
function deferred<T=void>(){
  let resolve!:(value:T|PromiseLike<T>)=>void,reject!:(reason?:unknown)=>void;
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};
}

test('complete isolated attachment evidence requires all checks and zero model calls on fatal PreInvocation',()=>{
  assert.equal(validAgyAttachmentProof(proof()),true);
  for(const missing of AGY_ATTACHMENT_REQUIRED_CHECKS)
    assert.equal(validAgyAttachmentProof({...proof(),checks:proof().checks.filter(c=>c!==missing)}),false,'missing '+missing);
  for(const simulatedModelRequests of [0,-1,1.5,21,NaN,undefined])
    assert.equal(validAgyAttachmentProof({...proof(),simulatedModelRequests}),false);
  for(const fatalTurnModelRequests of [1,-1,undefined])
    assert.equal(validAgyAttachmentProof({...proof(),fatalTurnModelRequests}),false);
});

for(const version of ['1.3.1','1.4.10','1.5.11','1.5.16','1.6.0-rc.1']){
  test('agy '+version+' admits images through exact-binary proof without a manual allowlist',options,async t=>{
    const f=fixture(t,version),manager=new AgyAttachmentCompatibility();let calls=0;
    assert.deepEqual(manager.status(f.config),{state:'unchecked',contract:AGY_ATTACHMENT_CONTRACT});
    assert.equal(await manager.isVerified(f.config,f.executable),false);
    const identity=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
    assert.equal(calls,1);assert.equal(identity.version,version);
    assert.equal(await manager.isVerified(f.config,f.executable),true);
    assert.equal(manager.status(f.config).state,'verified');
    assert.equal(f.certificates().length,1);
    assert.doesNotThrow(()=>assertAgyAttachmentIdentity(f.config,identity));
  });
}

test('concurrent image callers share one in-flight probe and reuse durable proof across restarts',options,async t=>{
  const f=fixture(t),manager=new AgyAttachmentCompatibility(),started=deferred(),finish=deferred();let calls=0;
  const probe=async()=>{calls++;started.resolve();await finish.promise;return proof();};
  const all=Promise.all(Array.from({length:6},()=>manager.ensure(f.config,f.executable,probe)));
  await started.promise;assert.equal(manager.status(f.config).state,'checking');assert.equal(calls,1);
  finish.resolve();const identities=await all;
  assert.equal(calls,1);assert.equal(new Set(identities.map(i=>i.fingerprint)).size,1);
  const fresh=new AgyAttachmentCompatibility();
  assert.equal(await fresh.isVerified(f.config,f.executable),true);
  await fresh.ensure(f.config,f.executable,async()=>{throw Error('must reuse saved certificate');});
});

test('in-place binary or media-hook changes invalidate cached attachment proof',options,async t=>{
  const f=fixture(t),manager=new AgyAttachmentCompatibility();let calls=0;
  const probe=async()=>{calls++;return proof();},before=await manager.ensure(f.config,f.executable,probe),st=statSync(f.executable);
  writeFileSync(f.executable,executableSource('1.5.16','B'));utimesSync(f.executable,st.atime,st.mtime);
  assert.throws(()=>assertAgyAttachmentIdentity(f.config,before),AgyAttachmentExecutableChanged);
  assert.equal(await manager.isVerified(f.config,f.executable),false);
  const second=await manager.ensure(f.config,f.executable,probe);
  assert.notEqual(second.binarySha256,before.binarySha256);assert.equal(calls,2);
  writeFileSync(f.hook,'// fixture media hook B\n');
  assert.equal(await manager.isVerified(f.config,f.executable),false);
  const third=await manager.ensure(f.config,f.executable,probe);
  assert.notEqual(third.adapterSha256,second.adapterSha256);assert.equal(calls,3);
});

test('retargeting symlink or upgrading past a failed binary re-verifies immediately without waiting for old cooldown',options,async t=>{
  const f=fixture(t,'1.5.15');let now=Date.UTC(2026,10,24),calls=0;
  const manager=new AgyAttachmentCompatibility(()=>now,50);
  await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>{calls++;throw Error('broken hook');}),/agy 1\.5\.15.*未通过/);
  assert.equal(manager.status(f.config).state,'unavailable');
  writeFileSync(f.executable,executableSource('1.5.16'));
  const upgraded=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
  assert.equal(upgraded.version,'1.5.16');assert.equal(calls,2);
  const link=join(f.dir,'agy-link'),next=join(f.dir,'agy-1.5.17');
  symlinkSync(f.executable,link);
  const viaLink=await manager.ensure(f.config,link,async()=>{calls++;return proof();});
  assert.equal(viaLink.fingerprint,upgraded.fingerprint);assert.equal(calls,2);
  writeFileSync(next,executableSource('1.5.17'),{mode:0o700});unlinkSync(link);symlinkSync(next,link);
  const retargeted=await manager.ensure(f.config,link,async()=>{calls++;return proof();});
  assert.equal(retargeted.version,'1.5.17');assert.notEqual(retargeted.executable,upgraded.executable);assert.equal(calls,3);
});

test('idle Antigravity runtime recycles automatically when the on-disk CLI upgrades between turns, and captures write_file/edit_file artifacts',async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-upgrade-runtime-'))),project=join(dir,'project');mkdirSync(project);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const drivers:FakeAgyDriver[]=[];
  const ctx=await createApp({dataDir:join(dir,'data'),port:4491},undefined,undefined,c=>{const d=new FakeAgyDriver(c);drivers.push(d);return d;});
  await ctx.app.ready();
  try{
    const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'Upgrade fixture',project,Date.now());
    const session=ctx.agyChats.create({id:randomUUID(),workspace_id:wid});
    await ctx.agyChats.update(session.id,{revision:1,launch:{mode:'plan',agent:'',sandbox:false,directories:[],schema:''}});
    const pair=newPairCode(ctx.store,ctx.config),res=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4491'},payload:{code:pair.code}});
    const headers={origin:'http://127.0.0.1:4491',cookie:res.cookies[0].name+'='+res.cookies[0].value};
    await ctx.app.inject({method:'POST',url:'/api/agy-chat/'+session.id+'/send',headers,payload:{operation_id:randomUUID(),message:'first turn'}});
    assert.equal(drivers.length,1);
    await drivers[0].ctx.onHook({kind:'PostToolUse',conversationId:drivers[0].nativeId,stepIdx:2,workspacePaths:[project],toolCall:{name:'write_file',args:{Path:project+'/plan.md',Content:'# Plan v1.5.16\n1. verify\n',ArtifactMetadata:{Summary:'Upgrade plan',UserFacing:true,RequestFeedback:true}}}},new AbortController().signal);
    const snap1=ctx.agyChats.snapshot(session.id);
    assert.equal(snap1.metadata.artifacts?.at(-1)?.path,project+'/plan.md');
    assert.match(snap1.metadata.artifacts?.at(-1)?.content||'',/Plan v1\.5\.16/);
    drivers[0].text('Done 1');drivers[0].result();
    drivers[0].staleExecutable=true;
    await ctx.app.inject({method:'POST',url:'/api/agy-chat/'+session.id+'/send',headers,payload:{operation_id:randomUUID(),message:'second turn after CLI upgrade'}});
    assert.equal(drivers.length,2,'stale idle worker must close and launch upgraded CLI');
    assert.equal(drivers[0].closed,true);
    assert.equal(drivers[1].ctx.session.native_id,drivers[0].nativeId,'conversation continuity preserved across CLI upgrade');
    assert.match(toolSummary('read_file',{Path:'/repo/server/agy-chat.ts'}),/server\/agy-chat\.ts/);
    assert.match(toolSummary('edit_file',{Path:'/repo/server/agy-driver.ts'}),/修改.*server\/agy-driver\.ts/);
    assert.match(toolSummary('invoke_subagent',{Role:'Protocol Verifier'}),/Protocol Verifier/);
    assert.match(toolSummary('update_steps',{steps:[{title:'a',status:'done'},{title:'b',status:'in_progress'}]}),/2 项/);
  }finally{await ctx.app.close();}
});
