import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,chmodSync,mkdirSync,symlinkSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import {FakeRpc} from './helpers.js';import {FakeChatDriver} from './claude-chat-helper.js';import {FakeAgyDriver} from './agy-helper.js';
import {loadConfig} from '../server/config.js';import {Store} from '../server/store.js';import {AgyAccounts} from '../server/agy-accounts.js';
import {parseAccountQuota,nativeAccountReader,type AccountReadResult,type AccountReader} from '../server/agy-account-monitor.js';
import {nativeAccountTier,applyAccountTier} from '../server/agy-account-identity.js';
import {parseAccountModels,accountCanUse,aggregateAccountModels,classifyAccountFailure,nextAccountCheck,type AgyAccount} from '../shared/agy-accounts.js';
const now=1791120000000;
const quota=(remaining=1,week=1)=>JSON.stringify({conversation_id:'',status:'SUCCESS',num_turns:0,usage:{input_tokens:0,output_tokens:0},command:{name:'usage',data:{groups:[{name:'Gemini Models',buckets:[{id:'gemini-weekly',window:'weekly',remaining_fraction:week,reset_time:new Date(now+2000000).toISOString()},{id:'gemini-5h',window:'5h',remaining_fraction:remaining,reset_time:new Date(now+100000).toISOString()}]},{name:'Claude and GPT models',buckets:[{window:'5h',remaining_fraction:1,reset_time:new Date(now+100000).toISOString()},{window:'weekly',remaining_fraction:1,reset_time:new Date(now+2000000).toISOString()}]}]}}});
const modelOutput='gemini-pro\tGemini Pro\nclaude-sonnet\tClaude Sonnet\n';
const success=(stdout:string):AccountReadResult=>({stdout,stderr:'',code:0});
function fixture(){const dir=mkdtempSync(join(tmpdir(),'agy-accounts-unit-')),config=loadConfig({dataDir:dir}),store=new Store(dir);let clock=now,fail='',quotaText=quota(),calls:string[]=[];
 const reader:AccountReader=async(id,kind)=>{calls.push(id+':'+kind);if(fail)return {stdout:JSON.stringify({status:'ERROR',error:fail,num_turns:0}),stderr:fail,code:1};return success(kind==='models'?modelOutput:quotaText);};
 const accounts=new AgyAccounts(config,store,reader,()=>clock);
 function add(label='A',enabled=true,state='ready',error=''){const id=randomUUID();store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,label,null,'fixture-tier',Number(enabled),100,state,JSON.stringify({customMigrationMetadata:'preserve',...(error?{error}:{})}),clock);return id;}
 return {dir,config,store,accounts,calls,add,setClock:(v:number)=>clock=v,setFail:(v:string)=>fail=v,setQuota:(v:string)=>quotaText=v,async close(){await accounts.monitor.close();store.close();rmSync(dir,{recursive:true,force:true});}};
}
const account=(extra:Partial<AgyAccount>={}):AgyAccount=>({id:'A',label:'A',enabled:true,priority:1,state:'ready',updatedAt:now,models:[{value:'gemini-pro',label:'Gemini Pro'}],modelsUpdatedAt:now,quotas:parseAccountQuota(quota()),...extra});

test('native TSV models with one tab and JSON models both parse without swallowing labels',()=>{
 assert.deepEqual(parseAccountModels(modelOutput),[{value:'gemini-pro',label:'Gemini Pro'},{value:'claude-sonnet',label:'Claude Sonnet'}]);
 assert.equal(parseAccountModels(JSON.stringify({models:[{id:'gemini-pro',display_name:'Gemini Pro'}]}))[0].label,'Gemini Pro');
 assert.deepEqual(parseAccountModels('Fetching available models...\nError: authentication required'),[]);
});
test('quota envelope preserves parent group for both 5h and weekly buckets',()=>{const result=parseAccountQuota(quota(.4,.8));assert.equal(result.length,4);assert.equal(result[0].model,'Gemini Models');assert.equal(result[0].window,'weekly');assert.equal(result[1].remaining,.4);assert.equal(result[1].resetAt,now+100000);});
test('quota parser refuses failed, generated and unknown payloads',()=>{
 assert.throws(()=>parseAccountQuota('{"status":"ERROR","error":"403 forbidden","num_turns":0}'),/403/);
 assert.throws(()=>parseAccountQuota('{"status":"SUCCESS","num_turns":1}'),/生成轮次/);
 assert.throws(()=>parseAccountQuota('{"status":"SUCCESS","num_turns":0,"usage":{"output_tokens":2}}'),/生成轮次/);
 assert.throws(()=>parseAccountQuota('{"status":"SUCCESS","num_turns":0}'),/未识别/);
});
test('routing requires every applicable quota window, and a passed reset is not recovery proof',()=>{
 assert.equal(accountCanUse(account({quotas:parseAccountQuota(quota(1,0))}),'gemini-pro'),false);
 assert.equal(accountCanUse(account({quotas:parseAccountQuota(quota(0,1))}),'gemini-pro'),false);
 assert.equal(accountCanUse(account({quotas:[{model:'Gemini Models',window:'5h',remaining:0,resetAt:1}]}),'gemini-pro'),false);
 assert.equal(accountCanUse(account({quotas:[{model:'*',window:'runtime',remaining:0}]}),'gemini-pro'),false);
 assert.equal(accountCanUse(account(),'not-supported'),false);
});
test('catalogue is a union with per-model eligible counts; fixed account is a filtered catalogue',()=>{
 const a=account(),b=account({id:'B',label:'B',models:[{value:'claude-sonnet',label:'Claude Sonnet'}]}),c=account({id:'C',label:'C',enabled:false});
 const all=aggregateAccountModels([a,b,c]);assert.equal(all.length,2);const gemini=all.find(m=>m.value==='gemini-pro')!;assert.equal(gemini.supportingAccounts,2);assert.equal(gemini.availableAccounts,1);
 assert.deepEqual(aggregateAccountModels([a,b,c],'B').map(m=>m.value),['claude-sonnet']);
 const blocked=aggregateAccountModels([account({quotas:parseAccountQuota(quota(1,0))})]);assert.equal(blocked[0].availableAccounts,0);
});
test('failure classifier distinguishes restrictions, revoked authorization and wrapped network errors',()=>{
 assert.equal(classifyAccountFailure('迁移后资格检查 loadCodeAssist 返回 HTTP 403'),'network');
 assert.equal(classifyAccountFailure('Account is not eligible for Antigravity'),'restricted');
 assert.equal(classifyAccountFailure('当前账号所在地区不可用'),'restricted');
 assert.equal(classifyAccountFailure('Eligibility check failed: failed to get profile picture: TLS handshake timeout'),'network');
 assert.equal(classifyAccountFailure('authentication required; authentication failed or timed out'),'auth');
 assert.equal(classifyAccountFailure('invalid_grant: refresh token revoked'),'auth');
});
test('retry timing is bounded and exhausted quota wakes shortly after its official reset',()=>{
 assert.equal(nextAccountCheck(now,undefined,0,[],true),now+300000);
 assert.equal(nextAccountCheck(now,'network',1,[],true),now+60000);
 assert.equal(nextAccountCheck(now,'network',9,[],true),now+900000);
 assert.equal(nextAccountCheck(now,'restricted',1,[],true),now+21600000);
 assert.equal(nextAccountCheck(now,undefined,0,[{model:'Gemini Models',remaining:0,resetAt:now+10000}],true),now+12000);
});
test('refresh saves native models and quota buckets, preserves migration metadata and emits change events',async()=>{const f=fixture();try{const id=f.add();let changed=0;f.accounts.monitor.onChanged=()=>changed++;await f.accounts.refresh(id);const a=f.accounts.get(id);assert.equal(a.models?.length,2);assert.equal(a.quotas.length,4);assert.equal(a.lastCheckedAt,now);assert.equal(a.nextRefreshAt,now+300000);assert.equal(a.tier,'fixture-tier');assert.equal(JSON.parse(f.store.one<any>('SELECT data FROM agy_accounts WHERE id=?',id)!.data).customMigrationMetadata,'preserve');assert(changed>=2);assert.equal(f.calls.length,2);}finally{await f.close();}});
test('failed query never wipes the preceding model or quota snapshot',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);f.setQuota('{"status":"SUCCESS","num_turns":0}');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).quotas.length,4);assert.equal(f.accounts.get(id).models?.length,2);assert.equal(f.accounts.get(id).failureKind,'protocol');}finally{await f.close();}});
test('an unavailable enabled account recovers on scheduled recheck, without a model task',async()=>{const f=fixture();try{const id=f.add('A',true,'error','TLS handshake timeout');f.setFail('TLS handshake timeout');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).state,'error');const due=f.accounts.get(id).nextRefreshAt!;f.setFail('');f.setClock(due+1);await f.accounts.monitor.tick();assert.equal(f.accounts.get(id).state,'ready');assert.equal(f.accounts.get(id).health,'ready');assert.equal(f.accounts.get(id).enabled,true);assert.equal(f.accounts.get(id).error,undefined);assert.equal(f.calls.length,3);}finally{await f.close();}});
test('disabled restricted account is rechecked slowly and never silently reenabled',async()=>{const f=fixture();try{const id=f.add('restricted',false,'error','HTTP 403');await f.accounts.monitor.tick();assert.equal(f.calls.length,0);f.setClock(now+21600001);await f.accounts.monitor.tick();assert.equal(f.accounts.get(id).state,'ready');assert.equal(f.accounts.get(id).enabled,false);assert.equal(f.accounts.models()[0].availableAccounts,0);}finally{await f.close();}});
test('refresh singleflight coalesces duplicate requests; healthy tick respects next scheduled time',async()=>{const f=fixture();try{const id=f.add();await Promise.all([f.accounts.refresh(id),f.accounts.refresh(id)]);assert.equal(f.calls.length,2);await f.accounts.monitor.tick();assert.equal(f.calls.length,2);f.setClock(now+300001);await f.accounts.monitor.tick();assert.equal(f.calls.length,4);}finally{await f.close();}});
test('active account checks defer without interrupting tasks',async()=>{const f=fixture();try{const id=f.add();f.accounts.monitor.isBusy=()=>true;await f.accounts.monitor.tick();assert.equal(f.calls.length,0);await assert.rejects(f.accounts.refresh(id),/正在执行任务/);assert.equal(f.accounts.get(id).state,'ready');}finally{await f.close();}});
test('explicit runtime exhaustion blocks routing until a successful native quota refresh',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);f.accounts.markExhausted(id,'gemini-pro');assert.equal(f.accounts.choose('gemini-pro'),undefined);await f.accounts.refresh(id);assert.equal(f.accounts.choose('gemini-pro')?.id,id);}finally{await f.close();}});
test('model union and refresh metadata persist across host object reconstruction',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);const restored=new AgyAccounts(f.config,f.store,async()=>assert.fail('must not query during reads'),()=>now);assert.equal(restored.models().length,2);assert.equal(restored.get(id).nextRefreshAt,now+300000);await restored.monitor.close();}finally{await f.close();}});
test('native reader uses bare models in isolated HOME and never leaks another provider into queries',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-readonly-runner-'));try{const executable=join(dir,'agy.mjs'),home=join(dir,'account');mkdirSync(home);writeFileSync(executable,'#!'+process.execPath+'\nif(process.env.GEMINI_API_KEY||!process.env.HOME.endsWith("account"))process.exit(2);const a=process.argv.slice(2);if(a.length===1&&a[0]==="models")console.log("gemini-pro\\tGemini Pro");else process.exit(3);\n');chmodSync(executable,0o700);
 const config=loadConfig({dataDir:join(dir,'data'),agyExecutable:executable} as any),reader=nativeAccountReader(config,()=>home,()=>({...process.env,HOME:home,GEMINI_API_KEY:'fixture-not-for-use'}));const result=await reader('A','models',new AbortController().signal);assert.equal(result.code,0);assert.equal(parseAccountModels(result.stdout).length,1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a transient profile-picture failure does not evict a previously usable account',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);f.setFail('Eligibility check failed: TLS handshake timeout');await f.accounts.refresh(id);const a=f.accounts.get(id);assert.equal(a.state,'ready');assert.equal(a.failureKind,'network');assert.equal(a.health,'retrying');assert.equal(a.quotas.length,4);assert.equal(f.accounts.choose('gemini-pro')?.id,id);assert.equal(a.nextRefreshAt,now+60000);}finally{await f.close();}});
test('unknown native query shape pauses auto polling instead of retrying a possible prompt',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);f.setQuota('{"status":"SUCCESS","num_turns":1}');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).health,'protocol_error');assert.equal(f.accounts.get(id).nextRefreshAt,undefined);const before=f.calls.length;f.setClock(now+10*24*60*60*1000);await f.accounts.monitor.tick();assert.equal(f.calls.length,before);}finally{await f.close();}});

test('an unsynced account cannot be chosen for an explicit model before its support is observed',()=>{const pending=account({models:undefined,modelsUpdatedAt:undefined});assert.equal(accountCanUse(pending,'gemini-pro'),false);assert.equal(accountCanUse(pending,''),true);});

test('generic Google HTML403, EOF, and proxy failures never constitute account ineligibility',()=>{
 for(const error of ['Eligibility check failed: request failed (code 403): <!DOCTYPE html><html><title>Error 403 (Forbidden)!!1</title>', 'Eligibility check failed: failed to get profile picture: Get "https://avatar.invalid": EOF','proxyconnect tcp: connection refused','loadCodeAssist: HTTP 403'])assert.equal(classifyAccountFailure(error),'network');
 assert.equal(classifyAccountFailure('This account is not eligible'),'restricted');assert.equal(classifyAccountFailure('Service not available in your country'),'restricted');assert.equal(classifyAccountFailure('invalid_grant: revoked refresh token'),'auth');
});
test('transient HTML403 followed by EOF keeps known-good snapshots and short retries without expelling the account',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);for(const err of ['Eligibility check failed: request failed (code 403): <!DOCTYPE html><html>blocked</html>','failed to get profile picture: EOF']){f.setFail(err);await f.accounts.refresh(id);const a=f.accounts.get(id);assert.equal(a.state,'ready');assert.equal(a.failureKind,'network');assert.equal(a.quotas.length,4);assert.equal(f.accounts.choose('gemini-pro')?.id,id);assert(a.nextRefreshAt!<now+21600000);assert(!a.error?.includes('<html>'));}f.setFail('');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).health,'ready');}finally{await f.close();}});
test('a revoked credential stays blocked through later network failures until a real successful refresh',async()=>{const f=fixture();try{const id=f.add();await f.accounts.refresh(id);f.setFail('invalid_grant: refresh token revoked');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).state,'error');for(let i=0;i<2;i++){f.setFail('TLS handshake timeout');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).state,'error');assert.equal(f.accounts.choose('gemini-pro'),undefined);}f.setFail('');await f.accounts.refresh(id);assert.equal(f.accounts.get(id).state,'ready');assert.equal(f.accounts.choose('gemini-pro')?.id,id);}finally{await f.close();}});

test('reenabling a freshly verified account immediately restores the normal five-minute observation cadence',async()=>{const f=fixture();try{const id=f.add('disabled',false);await f.accounts.refresh(id);assert.equal(f.accounts.get(id).nextRefreshAt,now+21600000);f.accounts.update(id,{enabled:true});assert.equal(f.accounts.get(id).nextRefreshAt,now+300000);assert.equal(f.accounts.get(id).state,'ready');f.setClock(now+300001);await f.accounts.monitor.tick();assert.equal(f.calls.length,4);}finally{await f.close();}});

test('native loadCodeAssist log extracts official Ultra, Pro, Free and Standard tiers without guessing',()=>{
 const wrap=(body:unknown)=>`I1127 22:27:02.863811 270 http_helpers.go:819] Response from https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist:\n${JSON.stringify(body,null,2)}\nI1127 22:27:05.614770 340 cache.go:216] Cache(loadCodeAssistResponse): Returning fresh value\n`;
 assert.equal(nativeAccountTier(wrap({currentTier:{id:'free-tier',name:'Antigravity'},paidTier:{id:'g1-ultra-lite-tier',name:'Google AI Ultra'}})),'Google AI Ultra');
 assert.equal(nativeAccountTier(wrap({currentTier:{id:'free-tier',name:'Antigravity'},paidTier:{id:'g1-pro-tier',name:'Google AI Pro'}})),'Google AI Pro');
 assert.equal(nativeAccountTier(wrap({currentTier:{id:'free-tier',name:'Antigravity'},paidTier:{id:'free-tier',name:'Antigravity Starter Quota'}})),'Free');
 assert.equal(nativeAccountTier(wrap({currentTier:{id:'standard-tier',name:'Antigravity'}})),'Standard');
 assert.equal(nativeAccountTier(wrap({paidTier:{id:'g1-pro-tier',name:'Google AI Pro'}})+wrap({paidTier:{id:'free-tier',name:'Antigravity Starter Quota'}})),undefined);
});

test('ready accounts missing tier backfill once on upgrade, update on plan changes, and preserve tier across transient errors',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-tier-sync-')),config=loadConfig({dataDir:dir}),store=new Store(dir);let clock=now,observedTier:string|undefined='Google AI Pro',fail='';
 const reader:AccountReader=async(_id,kind)=>fail?{stdout:'',stderr:fail,code:1}:{stdout:kind==='models'?modelOutput:quota(),stderr:'',code:0,...(kind==='quota'&&observedTier?{tier:observedTier}:{})};
 const accounts=new AgyAccounts(config,store,reader,()=>clock);
 try{
  const id=randomUUID();store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,'user@example.com','user@example.com',null,1,100,'ready','{}',clock);
  store.exec('INSERT INTO agy_account_observations VALUES(?,?)',id,JSON.stringify({lastCheckedAt:clock-10000,lastSuccessAt:clock-10000,nextRefreshAt:clock+290000}));
  assert.equal(accounts.monitor.nextCheck(id),clock);
  await accounts.monitor.tick();
  assert.equal(accounts.get(id).tier,'Google AI Pro');
  assert.equal(accounts.get(id).nextRefreshAt,clock+300000);
  fail='TLS handshake timeout';clock+=300001;
  await accounts.monitor.tick();
  assert.equal(accounts.get(id).tier,'Google AI Pro');
  fail='';observedTier='Google AI Ultra';clock+=60001;
  await accounts.monitor.tick();
  assert.equal(accounts.get(id).tier,'Google AI Ultra');
  assert.equal(applyAccountTier(store,randomUUID(),'Free',clock),false);
 }finally{await accounts.monitor.close();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('refreshToken prefers native CLI store, falls back to legacy stores read-only, and refuses symlinks or missing RT',async()=>{
 const f=fixture();
 try{
  assert.throws(()=>f.accounts.refreshToken(randomUUID()),/不存在/);
  const empty=f.add('empty');
  assert.throws(()=>f.accounts.refreshToken(empty),/尚未保存可复制的 RT/);
  const primary=f.add('primary'),primaryHome=f.accounts.home(primary);
  mkdirSync(join(primaryHome,'.gemini/antigravity-cli'),{recursive:true});
  writeFileSync(join(primaryHome,'.gemini/antigravity-cli/antigravity-oauth-token'),JSON.stringify({token:{access_token:'at-1',refresh_token:'1//synthetic-native-rt'},auth_method:'oauth'}));
  writeFileSync(join(primaryHome,'.gemini/jetski-standalone-oauth-token'),JSON.stringify({token:{refresh_token:'1//synthetic-cde-rt'}}));
  writeFileSync(join(primaryHome,'.gemini/oauth_creds.json'),JSON.stringify({refresh_token:'1//synthetic-imported-rt'}));
  assert.equal(f.accounts.refreshToken(primary),'1//synthetic-native-rt');
  const cdeOnly=f.add('cde'),cdeHome=f.accounts.home(cdeOnly);
  mkdirSync(join(cdeHome,'.gemini'),{recursive:true});
  writeFileSync(join(cdeHome,'.gemini/jetski-standalone-oauth-token'),JSON.stringify({token:{refresh_token:'  1//synthetic-cde-only  '}}));
  assert.equal(f.accounts.refreshToken(cdeOnly),'1//synthetic-cde-only');
  const imported=f.add('imported'),importedHome=f.accounts.home(imported);
  mkdirSync(join(importedHome,'.gemini'),{recursive:true});
  writeFileSync(join(importedHome,'.gemini/oauth_creds.json'),JSON.stringify({refresh_token:'1//synthetic-oauth-creds'}));
  assert.equal(f.accounts.refreshToken(imported),'1//synthetic-oauth-creds');
  const outside=join(f.dir,'outside-secret.json');
  writeFileSync(outside,JSON.stringify({token:{refresh_token:'1//must-not-follow-symlink'}}));
  const linked=f.add('linked'),linkedHome=f.accounts.home(linked);
  mkdirSync(join(linkedHome,'.gemini/antigravity-cli'),{recursive:true});
  symlinkSync(outside,join(linkedHome,'.gemini/antigravity-cli/antigravity-oauth-token'));
  assert.throws(()=>f.accounts.refreshToken(linked),/符号链接/);
 }finally{await f.close();}
});

test('POST /api/agy/accounts/:account/refresh-token enforces paired Origin auth, no-store headers, and never leaks RT into account lists or events',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-rt-route-')),ctx=await createApp({dataDir:dir,port:4591},(_c,_w,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>new FakeAgyDriver(c));
 try{
  const origin='http://127.0.0.1:4591',id=randomUUID(),secretRt='1//synthetic-route-rt-do-not-persist';
  ctx.store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,'rt.owner@example.com','rt.owner@example.com','Google AI Pro',0,100,'ready','{}',now);
  const home=ctx.agyChats.accounts.home(id);
  mkdirSync(join(home,'.gemini/antigravity-cli'),{recursive:true});
  writeFileSync(join(home,'.gemini/antigravity-cli/antigravity-oauth-token'),JSON.stringify({token:{refresh_token:secretRt}}),{mode:0o600});
  const unauth=await ctx.app.inject({method:'POST',url:`/api/agy/accounts/${id}/refresh-token`,headers:{origin},payload:{}});
  assert.equal(unauth.statusCode,401);
  const pair=newPairCode(ctx.store,ctx.config),paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code,name:'RT test'}}),cookie=paired.cookies[0];
  const cookieHeader=`${cookie.name}=${cookie.value}`;
  const noOrigin=await ctx.app.inject({method:'POST',url:`/api/agy/accounts/${id}/refresh-token`,headers:{cookie:cookieHeader},payload:{}});
  assert.equal(noOrigin.statusCode,403);
  const ok=await ctx.app.inject({method:'POST',url:`/api/agy/accounts/${id}/refresh-token`,headers:{origin,cookie:cookieHeader},payload:{}});
  assert.equal(ok.statusCode,200);
  assert.equal(ok.headers['cache-control'],'no-store');
  assert.deepEqual(ok.json(),{refreshToken:secretRt});
  const listed=await ctx.app.inject({method:'GET',url:'/api/agy/accounts',headers:{cookie:cookieHeader}});
  assert.equal(listed.statusCode,200);
  assert(!listed.body.includes(secretRt));
  assert(!JSON.stringify(ctx.store.all('SELECT * FROM events')).includes(secretRt));
 }finally{await ctx.app.close();rmSync(dir,{recursive:true,force:true});}
});
