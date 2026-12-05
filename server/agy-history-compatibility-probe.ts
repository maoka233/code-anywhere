import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,existsSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Config} from './config.js';
import type {AgySession} from '../shared/agy.js';
import {NativeAgyDriver} from './agy-driver.js';
import {canonicalNativeJson,nativeAgyFingerprint,nativeAgyText,type NativeAgyHistoryFactory,type NativeAgyHistoryConnection,type NativeAgyTrajectory} from './agy-native-history.js';
import {copyNativeConversationSnapshot} from './agy-native-transfer.js';
import {AgyNativeUndoArchive} from './agy-native-undo-backup.js';
import {planUndoFiles,verifyUndoFiles} from './agy-native-undo-files.js';

export interface AgyHistoryProbeReport {
 checks:string[];
 simulatedModelRequests:number;
 nativeMutationModelRequests:number;
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";
const IDLE='CASCADE_RUN_STATUS_IDLE';

/** Validate the installed binary against disposable native histories. No owner
 * history, credentials or model endpoint is used. The only admission-free
 * controller is a private callback supplied by NativeAgyHistoryClient; it is
 * never exported as an environment/config bypass.
 *
 * A deadline closes every owned process. An open already in flight is awaited,
 * registered and closed before rejection, so timeout cannot orphan a late
 * controller. Native startup/RPC/close also have their own bounded deadlines. */
export async function probeAgyHistoryCompatibility(
 config:Config,executable:string,openControl:NativeAgyHistoryFactory,
):Promise<AgyHistoryProbeReport> {
 if(process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec'))
  throw Error('此平台尚无已验证的原生历史隔离自检环境');
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-history-compat-')));
 chmodSync(dir,0o700);
 const data=join(dir,'data'),project=join(dir,'project'),temp=join(dir,'tmp');
 const sourceHome=join(dir,'source-home'),targetHome=join(dir,'target-home');
 for(const p of [data,project,temp,sourceHome,targetHome])mkdirSync(p,{mode:0o700});
 const edited=join(project,'fixture.txt'),created=join(project,'created.txt');
 const before='HISTORY_PROBE_BEFORE\n',after='HISTORY_PROBE_AFTER\n',createdText='HISTORY_PROBE_CREATED\n';
 const prompt='Edit only the supplied isolated fixture files using the supplied write tool, then respond HISTORY_PROBE_DONE.';
 writeFileSync(edited,before,{mode:0o600});
 const report:AgyHistoryProbeReport={checks:[],simulatedModelRequests:0,nativeMutationModelRequests:0};
 let requests=0,issued=false,mockError='',nativeId='',result:any,driver:NativeAgyDriver|undefined;
 let expired=false,closing=false,stage='isolated-startup',cleanupError:unknown;
 const clients=new Set<NativeAgyHistoryConnection>();
 const closed=new WeakMap<NativeAgyHistoryConnection,Promise<void>>();
 const end=Date.now()+180000;
 const check=()=>{if(expired||Date.now()>end){expired=true;throw Error('原生历史隔离自检超时');}};
 const closeClient=(client:NativeAgyHistoryConnection)=>{
  let pending=closed.get(client);
  if(!pending){pending=client.close().then(()=>{clients.delete(client);});closed.set(client,pending);}
  return pending;
 };
 let stopping:Promise<void>|undefined;
 const stopOwned=()=>{
  if(!stopping)stopping=(async()=>{
   const actions:Array<Promise<unknown>>=[...clients].map(closeClient);
   if(driver)actions.push(driver.close());
   const outcomes=await Promise.allSettled(actions);
   const failed=outcomes.find((o):o is PromiseRejectedResult=>o.status==='rejected');
   if(failed)throw failed.reason;
  })();
  return stopping;
 };
 const timer=setTimeout(()=>{
  expired=true;
  void stopOwned().catch(error=>{cleanupError=error;});
 },180000);
 timer.unref();
 const model:Server=createServer(async(req,res)=>{
  try{
   if(closing||expired)throw Error('isolated probe closed');
   let raw='',bytes=0;
   for await(const chunk of req){
    bytes+=chunk.length;if(bytes>4*1024*1024)throw Error('isolated request too large');
    raw+=chunk.toString('utf8');
   }
   if(++requests>8)throw Error('isolated request limit');
   const body=JSON.parse(raw||'{}');
   const declarations=Array.isArray(body.tools)?body.tools.flatMap((t:any)=>Array.isArray(t.functionDeclarations)?t.functionDeclarations:[]):[];
   const write=declarations.find((t:any)=>t.name==='write_file')||declarations.find((t:any)=>t.name==='write_to_file');
   let parts:any[]=[{text:'HISTORY_PROBE_DONE'}];
   if(write&&!issued){
    issued=true;
    parts=[[edited,after,true],[created,createdText,false]].map(([path,content,overwrite])=>({
     functionCall:{name:write.name,args:write.name==='write_file'
      ?{Path:path,Content:content,Overwrite:overwrite}
      :{TargetFile:path,CodeContent:content,Overwrite:overwrite,Description:'Isolated history compatibility check',toolSummary:'Fixture edit',toolAction:'Editing fixture'}},
    }));
   }
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.end('data: '+JSON.stringify({
    candidates:[{content:{role:'model',parts},finishReason:'STOP',index:0}],
    usageMetadata:{promptTokenCount:12,candidatesTokenCount:5,totalTokenCount:17},
   })+'\n\n');
  }catch(error){
   mockError=error instanceof Error?error.message:'isolated model failed';
   if(!res.headersSent)res.writeHead(400,{'Content-Type':'application/json'});
   res.end(JSON.stringify({error:'isolated compatibility fixture rejected request'}));
  }
 });
 model.requestTimeout=15000;model.headersTimeout=15000;
 let failure:unknown;
 try{
  await new Promise<void>((resolve,reject)=>{model.once('error',reject);model.listen(0,'127.0.0.1',resolve);});
  const port=(model.address() as {port:number}).port;
  const profile='(version 1)(allow default)(deny file-write*)'+
   '(allow file-write* (subpath '+JSON.stringify(dir)+') (literal "/dev/null"))'+
   '(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))'+
   '(allow network-outbound (remote unix-socket))'+
   '(deny file-read* (subpath '+JSON.stringify(join(homedir(),'.gemini'))+')'+
    ' (subpath '+JSON.stringify(join(homedir(),'.config/gcloud'))+')'+
    ' (subpath '+JSON.stringify(join(config.dataDir,'agy-accounts'))+'))';
  const wrapper=join(dir,'isolated-agy');
  // NativeAgyDriver's version/help calls do not set account HOME. Select the
  // disposable source HOME in that case; accept only our second HOME otherwise.
  // env -i prevents inheriting owner provider keys, OAuth helpers or plugins.
  writeFileSync(wrapper,
   '#!/bin/sh\nfixture_home='+quote(sourceHome)+'\n'+
   'case "$HOME" in '+quote(targetHome)+') fixture_home='+quote(targetHome)+' ;; esac\n'+
   'exec /usr/bin/sandbox-exec -p '+quote(profile)+' /usr/bin/env -i '+
   'HOME="$fixture_home" PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin '+
   'TMPDIR='+quote(temp)+' SSH_CONNECTION=pi-anywhere-isolated-history NO_COLOR=1 '+
   'GEMINI_API_KEY=fixture-only GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:'+port+' '+
   'HTTP_PROXY=http://127.0.0.1:1 HTTPS_PROXY=http://127.0.0.1:1 ALL_PROXY=http://127.0.0.1:1 '+
   'NO_PROXY=127.0.0.1,localhost,::1 '+
   'PI_ANYWHERE_AGY_SOCKET="$PI_ANYWHERE_AGY_SOCKET" PI_ANYWHERE_AGY_TOKEN="$PI_ANYWHERE_AGY_TOKEN" '+
   quote(executable)+' "$@"\n',{mode:0o700,flag:'wx'});
  const isolated:Config&{agyExecutable:string;agyInitializationMs:number}={
   ...config,dataDir:data,agentDir:join(data,'agent'),publicOrigin:'',port:0,
   agyExecutable:wrapper,agyInitializationMs:30000,
  };
  for(const home of [sourceHome,targetHome]){
   const native=join(home,'.gemini/antigravity-cli');mkdirSync(native,{recursive:true,mode:0o700});
   writeFileSync(join(native,'settings.json'),JSON.stringify({modelProvider:'gemini',enableTelemetry:false}),{mode:0o600,flag:'wx'});
  }
  const open:NativeAgyHistoryFactory=async ctx=>{
   check();
   if(ctx.config!==isolated||ctx.cwd!==project||![sourceHome,targetHome].includes(ctx.home))
    throw Error('原生兼容自检上下文越界');
   const client=await openControl(ctx);clients.add(client);
   if(expired||closing){await closeClient(client);check();throw Error('原生历史自检已关闭');}
   return client;
  };
  const readStable=async(client:NativeAgyHistoryConnection,id:string)=>{
   check();
   const first=await client.read(id),second=await client.read(id);
   assert.equal(first.id,id);assert.equal(first.status,IDLE);assert.equal(second.status,IDLE);
   assert.equal(second.fingerprint,first.fingerprint);
   assert.equal(canonicalNativeJson(second.steps),canonicalNativeJson(first.steps),'native history changed during readback');
   return second;
  };
  const connection=(home:string,id:string)=>open({config:isolated,cwd:project,home,nativeId:id});
  const filesAfter=()=>{
   assert.equal(readFileSync(edited,'utf8'),after);
   assert.equal(readFileSync(created,'utf8'),createdText);
  };
  stage='fixture-native-turn';
  const now=Date.now(),session:AgySession={
   id:randomUUID(),workspace_id:randomUUID(),title:'Isolated history compatibility check',
   native_id:null,model:'',effort:'auto',permission_mode:'bypass',archived:0,
   created_at:now,updated_at:now,revision:0,
  };
  let nativeFailure:Error|undefined;
  driver=new NativeAgyDriver({
   config:isolated,session,cwd:project,account:{id:randomUUID(),home:sourceHome},
   onEvent:event=>{if(event.event==='init')nativeId=event.conversation_id;if(event.event==='result')result=event.result;},
   onNotice:()=>{},
   onExit:error=>{if(error)nativeFailure=Error('隔离原生执行器提前退出');},
   onHook:async input=>{
    if(input.kind!=='PreToolUse')return {};
    const call=input.toolCall,path=call?.args.Path??call?.args.TargetFile;
    return call&&['write_file','write_to_file'].includes(call.name)&&[edited,created].includes(String(path))
     ?{decision:'allow'}:{decision:'deny',reason:'Only isolated compatibility fixture files are allowed'};
   },
  });
  await driver.ready;check();driver.send(prompt);
  const modelEnd=Math.min(end,Date.now()+60000);
  while(!result&&!nativeFailure&&Date.now()<modelEnd){check();await sleep(50);}
  if(nativeFailure)throw nativeFailure;
  assert.equal(result?.status,'SUCCESS','isolated native turn did not complete');
  assert.equal(mockError,'');assert(issued,'native write tool was not declared');
  assert.match(nativeId,/^[a-f0-9-]{36}$/i);filesAfter();
  await driver.close();driver=undefined;
  const modelCalls=requests;
  assert(modelCalls>=1&&modelCalls<=8);
  let original:NativeAgyTrajectory;
  let fullFork:NativeAgyTrajectory;
  stage='read-and-fork';
  const source=await connection(sourceHome,nativeId);
  try{
   original=await readStable(source,nativeId);
   assert(original.steps.length>1);
   assert.equal(original.steps.filter(s=>s.type==='CORTEX_STEP_TYPE_USER_INPUT').length,1);
   assert.equal(nativeAgyText(original.steps[0]),prompt);
   report.checks.push('history-stable-read');
   const fork=await source.forkAll(original);
   fullFork=await readStable(source,fork);
   assert.notEqual(fork,nativeId);
   assert(fullFork.steps.length>=original.steps.length);
   assert.equal(nativeAgyFingerprint(fullFork.steps.slice(0,original.steps.length)),original.fingerprint);
   for(const extra of fullFork.steps.slice(original.steps.length))
    assert(extra.type==='CORTEX_STEP_TYPE_SYSTEM_MESSAGE'&&extra.systemMessage?.eventType==='fork_notice');
   report.checks.push('fork-prefix');
   // Preserve this complete fork for cross-HOME readback before testing rewind.
   await copyNativeConversationSnapshot(sourceHome,targetHome,fork);
   await source.rewindConversation(fork,0,original);
   const shortened=await readStable(source,fork);
   assert.equal(shortened.steps.length,1);
   assert.equal(shortened.fingerprint,nativeAgyFingerprint(original.steps.slice(0,1)));
   assert.equal((await readStable(source,nativeId)).fingerprint,original.fingerprint);
   filesAfter();assert.equal(requests,modelCalls);
   report.checks.push('fork-rewind');
  }finally{await closeClient(source);}
  stage='cross-home-readback';
  const target=await connection(targetHome,fullFork!.id);
  try{
   const loaded=await readStable(target,fullFork!.id);
   assert.equal(loaded.steps.length,fullFork!.steps.length);
   assert.equal(loaded.fingerprint,fullFork!.fingerprint);
   assert.equal(nativeAgyFingerprint(loaded.steps.slice(0,original!.steps.length)),original!.fingerprint);
  }finally{await closeClient(target);}
  report.checks.push('cross-home-readback');assert.equal(requests,modelCalls);
  stage='file-preview-and-same-id-undo';
  const archive=new AgyNativeUndoArchive(isolated);
  const undo=await connection(sourceHome,nativeId);
  let saved;
  try{
   assert(undo.previewRevert&&undo.revertInPlace&&undo.assertExclusive,'native direct undo capability missing');
   const current=await readStable(undo,nativeId);
   assert.equal(current.fingerprint,original!.fingerprint);
   const preview=await undo.previewRevert(nativeId,-1);
   const plan=planUndoFiles(preview,[project]);
   assert.equal(plan.length,2);
   const modified=plan.find(f=>f.before.path===edited),removed=plan.find(f=>f.before.path===created);
   assert(modified&&removed);assert.equal(modified.view.action,'modify');assert.equal(removed.view.action,'delete');
   assert(modified.view.diff.split('\n').includes('-HISTORY_PROBE_AFTER'));
   assert(modified.view.diff.split('\n').includes('+HISTORY_PROBE_BEFORE'));
   report.checks.push('file-preview');
   saved=await archive.capture(randomUUID(),session.id,[{id:nativeId,owner:null,home:sourceHome,trajectory:current}],
    {messages:[],meta:null,approvals:[],runId:null,accountId:null},plan);
   await undo.assertExclusive([join(sourceHome,'.gemini/antigravity-cli/conversations',nativeId+'.db')]);
   check();await undo.revertInPlace(current,-1,false);
   const empty=await readStable(undo,nativeId);
   assert.equal(empty.id,nativeId);assert.equal(empty.steps.length,0);
   assert(verifyUndoFiles(plan,'after'));
   assert.equal(readFileSync(edited,'utf8'),before);assert.equal(existsSync(created),false);
   assert.equal(requests,modelCalls);
   report.checks.push('same-id-file-undo');
  }finally{await closeClient(undo);}
  stage='backup-restore';
  check();await archive.restore(saved!,true);filesAfter();
  const restored=await connection(sourceHome,nativeId);
  try{
   const history=await readStable(restored,nativeId);
   assert.equal(history.fingerprint,original!.fingerprint);assert.equal(history.steps.length,original!.steps.length);
   report.checks.push('backup-restore');
   assert(restored.revertInPlace&&restored.assertExclusive);
   await restored.assertExclusive([join(sourceHome,'.gemini/antigravity-cli/conversations',nativeId+'.db')]);
   stage='conversation-only-undo';
   check();await restored.revertInPlace(history,-1,true);
   const empty=await readStable(restored,nativeId);
   assert.equal(empty.id,nativeId);assert.equal(empty.steps.length,0);filesAfter();
   report.checks.push('conversation-only-undo');
  }finally{await closeClient(restored);}
  check();assert.equal(mockError,'');assert.equal(requests,modelCalls);
  report.simulatedModelRequests=modelCalls;report.nativeMutationModelRequests=requests-modelCalls;
  report.checks.push('mutation-no-model-input');
 }catch(error){
  failure=Error('原生历史自动自检未通过（'+stage+'）：'+(error instanceof Error?error.message:String(error)));
 }finally{
  closing=true;clearTimeout(timer);
  // stopOwned may have been started by the deadline while openControl was in
  // flight. Close the final registered set as well and await every receipt.
  try{await stopOwned();}catch(error){cleanupError=error;}
  const remaining=await Promise.allSettled([...clients].map(closeClient));
  const failed=remaining.find((o):o is PromiseRejectedResult=>o.status==='rejected');
  if(failed)cleanupError=failed.reason;
  if(model.listening){
   model.closeAllConnections();
   await new Promise<void>(resolve=>model.close(()=>resolve()));
  }
  if(!cleanupError)rmSync(dir,{recursive:true,force:true});
 }
 if(cleanupError)throw Error('原生历史隔离自检进程退出未确认，临时数据已保留；未放行历史操作');
 if(failure)throw failure;
 check();
 return report;
}
