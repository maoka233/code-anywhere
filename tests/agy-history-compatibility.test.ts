import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,unlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Config} from '../server/config.js';
import {
 AgyHistoryCompatibility,AgyHistoryExecutableChanged,AGY_HISTORY_CONTRACT,
 AGY_HISTORY_REQUIRED_CHECKS,identifyAgyHistory,assertAgyHistoryIdentity,validAgyHistoryProof,
} from '../server/agy-history-compatibility.js';

// Only the compatibility manager is exercised here. The native executable is a
// --version-only stub; the injected probe result is synthetic and never stands
// in for the separate isolated installed-CLI regression.
const options={skip:process.platform==='win32',timeout:15000};
const proof=()=>({
 checks:[...AGY_HISTORY_REQUIRED_CHECKS],
 simulatedModelRequests:3,nativeMutationModelRequests:0,
});
function executableSource(version:string,build='A'){
 return '#!'+process.execPath+'\nif(process.argv[2]!=="--version")process.exit(91);\nprocess.stdout.write('+JSON.stringify(version+'\n')+');\n// build '+build+'\n';
}
function fixture(t:TestContext,version='1.5.11'){
 const dir=mkdtempSync(join(tmpdir(),'pa-agy-compatibility-')),dataDir=join(dir,'data'),scripts=join(dir,'scripts');
 mkdirSync(dataDir);mkdirSync(scripts);
 const executable=join(dir,'agy'),worker=join(scripts,'agy-worker.mjs');
 writeFileSync(executable,executableSource(version),{mode:0o700});writeFileSync(worker,'// fixture worker A\n');
 const config:Config={root:dir,dataDir,port:0,host:'127.0.0.1',publicOrigin:'',agentDir:join(dataDir,'agent'),defaultProvider:'',defaultModel:'',defaultThinking:'off',maxActive:1,idleMs:1000,piCli:join(dir,'unused-pi-cli')};
 const certificates=()=>{const cache=join(dataDir,'agy-history-compatibility');return existsSync(cache)?readdirSync(cache).filter(name=>name.endsWith('.json')).map(name=>join(cache,name)):[];};
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return {dir,dataDir,scripts,executable,worker,config,certificates};
}
function deferred<T=void>(){
 let resolve!:(value:T|PromiseLike<T>)=>void,reject!:(reason?:unknown)=>void;
 const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};
}

test('complete isolated evidence is required, including zero model requests during mutations',()=>{
 assert.equal(validAgyHistoryProof(proof()),true);
 for(const missing of AGY_HISTORY_REQUIRED_CHECKS)assert.equal(validAgyHistoryProof({...proof(),checks:proof().checks.filter(c=>c!==missing)}),false,'missing '+missing);
 for(const simulatedModelRequests of [0,-1,1.5,21,NaN,undefined])assert.equal(validAgyHistoryProof({...proof(),simulatedModelRequests}),false);
 for(const nativeMutationModelRequests of [1,-1,undefined])assert.equal(validAgyHistoryProof({...proof(),nativeMutationModelRequests}),false);
 for(const value of [null,undefined,{},[],{...proof(),checks:'history-stable-read'}])assert.equal(validAgyHistoryProof(value),false);
});

for(const version of ['1.4.10','1.5.11','1.5.12','1.5.12-rc.1']){
 test('agy '+version+' requires successful exact-binary proof without a version allowlist',options,async t=>{
  const f=fixture(t,version),manager=new AgyHistoryCompatibility();let calls=0;
  assert.deepEqual(manager.status(f.config),{state:'unchecked',contract:AGY_HISTORY_CONTRACT});
  const identity=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
  assert.equal(calls,1);assert.equal(identity.version,version);assert.match(identity.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(manager.status(f.config).state,'verified');assert.equal(manager.status(f.config).version,version);
  assert.equal(f.certificates().length,1);assert.doesNotThrow(()=>assertAgyHistoryIdentity(f.config,identity));
 });
}

test('concurrent callers share one pending probe and then reuse its certificate',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility(),started=deferred(),finish=deferred();let calls=0;
 const probe=async()=>{calls++;started.resolve();await finish.promise;return proof();};
 const all=Promise.all(Array.from({length:8},()=>manager.ensure(f.config,f.executable,probe)));
 await started.promise;assert.equal(manager.status(f.config).state,'checking');assert.equal(calls,1);
 finish.resolve();const identities=await all;
 assert.equal(calls,1);assert.equal(new Set(identities.map(i=>i.fingerprint)).size,1);
 await manager.ensure(f.config,f.executable,async()=>{throw Error('verified binary must not probe again');});
 assert.equal(f.certificates().length,1);
});

test('a new manager reuses durable proof for the same binary and adapter',options,async t=>{
 const f=fixture(t),first=new AgyHistoryCompatibility(),second=new AgyHistoryCompatibility();let calls=0;
 const identity=await first.ensure(f.config,f.executable,async()=>{calls++;return proof();});
 const restored=await second.ensure(f.config,f.executable,async()=>{throw Error('restart must load the exact certificate');});
 assert.equal(restored.fingerprint,identity.fingerprint);assert.equal(calls,1);
 assert.equal(second.status(f.config).state,'verified');
 assert.equal(second.status(f.config).verifiedAt,first.status(f.config).verifiedAt);
});

test('same-version replacement with equal size and restored mtime invalidates binary proof',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility();let calls=0;
 const probe=async()=>{calls++;return proof();},before=await manager.ensure(f.config,f.executable,probe),st=statSync(f.executable);
 writeFileSync(f.executable,executableSource('1.5.11','B'));utimesSync(f.executable,st.atime,st.mtime);
 assert.equal(statSync(f.executable).size,st.size);
 assert.throws(()=>assertAgyHistoryIdentity(f.config,before),AgyHistoryExecutableChanged);
 const after=await manager.ensure(f.config,f.executable,probe);
 assert.equal(after.version,before.version);assert.notEqual(after.binarySha256,before.binarySha256);
 assert.notEqual(after.fingerprint,before.fingerprint);assert.equal(calls,2);assert.equal(f.certificates().length,2);
});

test('worker code and newly present adapter helper invalidate the cached contract',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility();let calls=0;
 const probe=async()=>{calls++;return proof();},first=await manager.ensure(f.config,f.executable,probe);
 writeFileSync(f.worker,'// fixture worker B\n');
 const second=await manager.ensure(f.config,f.executable,probe);
 assert.equal(second.binarySha256,first.binarySha256);assert.notEqual(second.adapterSha256,first.adapterSha256);
 writeFileSync(join(f.scripts,'native-process-worker.mjs'),'// helper became available\n');
 const third=await manager.ensure(f.config,f.executable,probe);
 assert.notEqual(third.adapterSha256,second.adapterSha256);assert.equal(calls,3);
});

test('retargeting the executable symlink does not inherit the old target certificate',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility(),link=join(f.dir,'agy-link'),other=join(f.dir,'agy-next');let calls=0;
 const probe=async()=>{calls++;return proof();};
 symlinkSync(f.executable,link);const first=await manager.ensure(f.config,link,probe);
 writeFileSync(other,executableSource('1.5.11'),{mode:0o700});unlinkSync(link);symlinkSync(other,link);
 const second=await manager.ensure(f.config,link,probe);
 assert.equal(first.binarySha256,second.binarySha256);assert.notEqual(first.executable,second.executable);
 assert.notEqual(first.fingerprint,second.fingerprint);assert.equal(calls,2);
});

test('failed probes have a bounded cooldown and automatically retry when it expires',options,async t=>{
 const f=fixture(t);let now=Date.UTC(2026,10,18),calls=0;
 const manager=new AgyHistoryCompatibility(()=>now,50),fail=async()=>{calls++;throw Error('fixture native contract failed');};
 await assert.rejects(()=>manager.ensure(f.config,f.executable,fail),/自动兼容验证未通过/);
 assert.equal(calls,1);assert.equal(manager.status(f.config).state,'unavailable');
 assert.equal(manager.status(f.config).retryAt,now+50);assert.deepEqual(f.certificates(),[]);
 now+=49;await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>{calls++;return proof();}),/fixture native contract failed/);assert.equal(calls,1);
 now++;const identity=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
 assert.equal(identity.version,'1.5.11');assert.equal(calls,2);assert.equal(manager.status(f.config).state,'verified');
});

test('a newer binary failing verification cannot fall back to older successful evidence',options,async t=>{
 const f=fixture(t,'1.5.11');let now=Date.UTC(2026,10,18),calls=0;
 const manager=new AgyHistoryCompatibility(()=>now,50);
 const previous=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
 writeFileSync(f.executable,executableSource('1.5.12'));
 await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>{calls++;throw Error('new binary incompatible');}),/agy 1\.5\.12.*未通过/);
 assert.equal(calls,2);assert.equal(manager.status(f.config).state,'unavailable');assert.equal(manager.status(f.config).version,'1.5.12');
 assert.deepEqual(f.certificates().map(p=>JSON.parse(readFileSync(p,'utf8')).fingerprint),[previous.fingerprint]);
 // A distinct upgrade is not held behind the failed binary's cooldown.
 writeFileSync(f.executable,executableSource('1.5.13'));
 const recovered=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
 assert.equal(recovered.version,'1.5.13');assert.equal(calls,3);
});

test('binary changes during a probe reject its result without writing a certificate',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility();let calls=0;
 await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>{
  calls++;writeFileSync(f.executable,executableSource('1.5.11','B'));return proof();
 }),AgyHistoryExecutableChanged);
 assert.equal(manager.status(f.config).state,'unchecked','changed identity must not remain stuck checking');
 assert.deepEqual(f.certificates(),[]);
 const identity=await manager.ensure(f.config,f.executable,async()=>{calls++;return proof();});
 assert.equal(identity.version,'1.5.11');assert.equal(calls,2);assert.equal(f.certificates().length,1);
});

test('worker changes during a probe reject its result without authorizing the new adapter',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility();
 await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>{
  writeFileSync(f.worker,'// changed while probe runs\n');return proof();
 }),AgyHistoryExecutableChanged);
 assert.equal(manager.status(f.config).state,'unchecked','changed identity must not remain stuck checking');
 assert.deepEqual(f.certificates(),[]);
});

test('incomplete probe evidence never creates an admission certificate',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility();
 await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>({...proof(),checks:proof().checks.slice(1)})),/未完成全部检查/);
 assert.deepEqual(f.certificates(),[]);assert.equal(manager.status(f.config).state,'unavailable');
});

for(const [name,change]of [
 ['invalid JSON',()=>'{not valid'],
 ['missing required proof',(v:any)=>JSON.stringify({...v,proof:{...v.proof,checks:v.proof.checks.slice(1)}})],
 ['unexpected mutation request',(v:any)=>JSON.stringify({...v,proof:{...v.proof,nativeMutationModelRequests:1}})],
 ['wrong adapter contract',(v:any)=>JSON.stringify({...v,contract:'future-unverified-contract'})],
 ['wrong binary digest',(v:any)=>JSON.stringify({...v,binarySha256:'0'.repeat(64)})],
 ['wrong platform',(v:any)=>JSON.stringify({...v,platform:'unverified-platform'})],
 ['invalid verified timestamp',(v:any)=>JSON.stringify({...v,verifiedAt:'not-a-date'})],
] as Array<[string,(value:any)=>string]>){
 test('cache with '+name+' is discarded and verified again',options,async t=>{
  const f=fixture(t),manager=new AgyHistoryCompatibility();let calls=0;
  const probe=async()=>{calls++;return proof();};
  await manager.ensure(f.config,f.executable,probe);
  const path=f.certificates()[0],value=JSON.parse(readFileSync(path,'utf8'));writeFileSync(path,change(value));
  const next=new AgyHistoryCompatibility();await next.ensure(f.config,f.executable,probe);
  assert.equal(calls,2);assert.equal(next.status(f.config).state,'verified');
  assert.equal(validAgyHistoryProof(JSON.parse(readFileSync(path,'utf8')).proof),true);
 });
}

test('malformed version output is rejected before any probe is admitted',options,async t=>{
 const f=fixture(t,'1.5.11garbage'),manager=new AgyHistoryCompatibility();let called=false;
 await assert.rejects(()=>manager.ensure(f.config,f.executable,async()=>{called=true;return proof();}),/无法识别 agy/);
 assert.equal(called,false);assert.deepEqual(f.certificates(),[]);
});

test('an identity read alone never marks an executable verified',options,async t=>{
 const f=fixture(t),manager=new AgyHistoryCompatibility(),identity=await identifyAgyHistory(f.config,f.executable);
 assert.equal(identity.version,'1.5.11');assert.equal(manager.status(f.config).state,'unchecked');
 assert.deepEqual(f.certificates(),[]);
});
