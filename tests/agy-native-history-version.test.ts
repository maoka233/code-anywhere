import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Config} from '../server/config.js';
import {NativeAgyHistoryClient,type AgyHistoryContext} from '../server/agy-native-history.js';
import {AgyHistoryCompatibility,AGY_HISTORY_REQUIRED_CHECKS} from '../server/agy-history-compatibility.js';

// This process/HTTP fixture tests admission and lifecycle, not actual CLI compatibility.
const workerSource=String.raw`
import {createServer} from 'node:http';
import {appendFileSync,writeFileSync} from 'node:fs';
const root=new URL('../',import.meta.url),marker=name=>new URL(name,root),args=process.argv.slice(2);
const nativeId=args[args.indexOf('--conversation')+1],log=args[args.indexOf('--log-file')+1];
const csrf=args.find(a=>a.startsWith('--csrf_token='))?.slice(13);let closing=false;
writeFileSync(marker('worker.started'),String(process.pid));
const server=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
 appendFileSync(marker('rpc.log'),req.url+'\n');
 if(req.method!=='POST'||req.headers['x-codeium-csrf-token']!==csrf||
    req.headers['connect-protocol-version']!=='1'||
    req.url!=='/exa.language_server_pb.LanguageServerService/GetCascadeTrajectory'||body.cascadeId!==nativeId){
  res.writeHead(400,{'Content-Type':'application/json'});
  res.end(JSON.stringify({code:'invalid_argument',message:'fixture contract mismatch'}));return;
 }
 res.writeHead(200,{'Content-Type':'application/json'});
 res.end(JSON.stringify({trajectory:{cascadeId:nativeId,steps:[{
  type:'CORTEX_STEP_TYPE_USER_INPUT',status:'CORTEX_STEP_STATUS_DONE',
  userInput:{items:[{text:'isolated-history-fixture'}]}
 }]},numTotalSteps:1,status:'CASCADE_RUN_STATUS_IDLE'}));
});
server.listen(0,'127.0.0.1',()=>{
 writeFileSync(log,'random port at '+server.address().port+' for HTTP\n');
 process.stdout.write(JSON.stringify({event:'init',conversation_id:nativeId})+'\n');
});
function stop(){if(closing)return;closing=true;server.close(()=>{writeFileSync(marker('worker.closed'),'closed');process.exit(0);});}
process.stdin.on('data',chunk=>appendFileSync(marker('stdin.log'),chunk));
process.stdin.on('end',stop);process.stdin.resume();process.on('SIGTERM',stop);
`;
function fixture(version:string){
 const dir=mkdtempSync(join(tmpdir(),'pa-agy-history-version-')),dataDir=join(dir,'data'),home=join(dir,'home'),cwd=join(dir,'project');
 for(const path of [dataDir,home,cwd,join(dir,'scripts')])mkdirSync(path);
 const executable=join(dir,'fixture-agy');
 writeFileSync(executable,'#!'+process.execPath+'\nif(process.argv[2]!=="--version")process.exit(91);\nprocess.stdout.write('+JSON.stringify(version+'\n')+');\n',{mode:0o700});
 writeFileSync(join(dir,'scripts/agy-worker.mjs'),workerSource);
 const config:Config&{agyExecutable:string}={root:dir,dataDir,agyExecutable:executable,port:0,host:'127.0.0.1',publicOrigin:'',agentDir:join(dataDir,'agent'),defaultProvider:'',defaultModel:'',defaultThinking:'off',maxActive:1,idleMs:1000,piCli:join(dir,'unused-pi-cli')};
 const context:AgyHistoryContext={config,home,cwd,nativeId:randomUUID()};
 return {dir,dataDir,context,started:join(dir,'worker.started'),closed:join(dir,'worker.closed'),requests:join(dir,'rpc.log'),stdin:join(dir,'stdin.log')};
}
const options={skip:process.platform==='win32',timeout:20000};
// A synthetic certificate is deliberately confined to this process/HTTP
// fixture's temporary binary + worker + data directory. This tests admission,
// identity binding, RPC ownership and cleanup; the separate OS-sandboxed
// installed-native probe is the evidence for real CLI compatibility.
const fixtureProof=()=>({
 checks:[...AGY_HISTORY_REQUIRED_CHECKS],
 simulatedModelRequests:3,nativeMutationModelRequests:0,
});
for(const version of ['1.4.10','1.5.11','1.5.12','1.5.12-rc.1']){
 test('verified exact agy '+version+' reads only owned history without input',options,async t=>{
  const f=fixture(version);t.after(()=>rmSync(f.dir,{recursive:true,force:true}));
  const manager=new AgyHistoryCompatibility();
  const identity=await manager.ensure(f.context.config,(f.context.config as Config&{agyExecutable:string}).agyExecutable,async()=>fixtureProof());
  let client:NativeAgyHistoryClient|undefined;
  try{
   client=await NativeAgyHistoryClient.open(f.context);
   await assert.rejects(()=>client!.read(randomUUID()),/不属于本次操作/);
   assert.equal(existsSync(f.requests),false,'foreign native ID must not reach RPC');
   const history=await client.read(f.context.nativeId);
   assert.equal(history.id,f.context.nativeId);assert.equal(history.status,'CASCADE_RUN_STATUS_IDLE');
   assert.equal(history.steps.length,1);assert.deepEqual(history.steps[0].userInput?.items,[{text:'isolated-history-fixture'}]);
   assert.match(history.fingerprint,/^[a-f0-9]{64}$/);
   assert.equal(readFileSync(f.requests,'utf8'),'/exa.language_server_pb.LanguageServerService/GetCascadeTrajectory\n');
   await client.close();assert(existsSync(f.started));assert(existsSync(f.closed));
   assert.equal(existsSync(f.stdin),false,'history control must not submit input');
   assert.deepEqual(readdirSync(f.dataDir),['agy-history-compatibility'],'only the compatibility cache remains');
   assert.deepEqual(readdirSync(join(f.dataDir,'agy-history-compatibility')),[identity.fingerprint+'.json']);
   await assert.rejects(()=>client!.read(f.context.nativeId),/已关闭/);
  }finally{await client?.close();}
 });
}

test('a same-version executable change blocks read and fork RPCs on an open controller',options,async t=>{
 const f=fixture('1.5.11');t.after(()=>rmSync(f.dir,{recursive:true,force:true}));
 const executable=(f.context.config as Config&{agyExecutable:string}).agyExecutable;
 await new AgyHistoryCompatibility().ensure(f.context.config,executable,async()=>fixtureProof());
 let client:NativeAgyHistoryClient|undefined;
 try{
  client=await NativeAgyHistoryClient.open(f.context);
  const history=await client.read(f.context.nativeId),requests=readFileSync(f.requests,'utf8');
  assert.equal(requests,'/exa.language_server_pb.LanguageServerService/GetCascadeTrajectory\n');
  writeFileSync(executable,readFileSync(executable,'utf8')+'\n// same version, changed executable after open\n');
  await assert.rejects(()=>client!.read(f.context.nativeId),/检查期间发生变化/);
  await assert.rejects(()=>client!.forkAll(history),/检查期间发生变化/);
  assert.equal(readFileSync(f.requests,'utf8'),requests,'changed identity must fail before either RPC is sent');
  await client.close();assert(existsSync(f.closed),'identity rejection must still allow confirmed close');
  assert.equal(existsSync(f.stdin),false,'no model input or automatic replay');
  assert.deepEqual(readdirSync(f.dataDir),['agy-history-compatibility']);
 }finally{await client?.close();}
});
