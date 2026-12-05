/** Explicit owner recovery: prepare a private copy, compact via original Pi RPC,
 * verify a native checkpoint, then optionally commit after an idle host drain.
 * Never sends prompt/continue, executes client tools, or edits an upstream service. */
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,renameSync,chmodSync,existsSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';import {homedir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';import {execFileSync} from 'node:child_process';
import {loadConfig} from '../server/config.js';import {PiRpc} from '../server/rpc.js';
import {SessionManager,estimateTokens} from '@earendil-works/pi-coding-agent';
const config=loadConfig(),digest=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
const stateFile=join(config.dataDir,'state.sqlite');
const activeSQL="SELECT id,session_id,state FROM runs WHERE state IN ('queued','starting','running','retrying','waiting_for_user','cancelling')";
const db=(readOnly=true)=>new DatabaseSync(stateFile,{readOnly});
const save=(p:string,v:unknown)=>{writeFileSync(p,JSON.stringify(v,null,2)+'\n',{mode:0o600});chmodSync(p,0o600);};
function rows(file:string){return readFileSync(file,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));}
const [mode,target]=process.argv.slice(2);if(!['--prepare','--apply'].includes(mode)||!target)throw Error('Usage: --prepare <session UUID> | --apply <verified manifest path>');
if(mode==='--prepare'){
 if(!/^[a-f0-9-]{36}$/.test(target))throw Error('Invalid session UUID');
 const index=db();let s:any,workspace:any;try{s=index.prepare('SELECT * FROM sessions WHERE id=?').get(target);if(!s)throw Error('Session not found');workspace=index.prepare('SELECT * FROM workspaces WHERE id=?').get(s.workspace_id);if(index.prepare(activeSQL).all().some((r:any)=>r.session_id===target))throw Error('Target task is active; stop it through Pi before recovery. Nothing replayed.');}finally{index.close();}
 const source=resolve(s.pi_path);if(!source.startsWith(resolve(config.dataDir,'sessions')+'/'))throw Error('Expected an owned native session');
 const original=readFileSync(source),before=rows(source),dir=join(config.dataDir,'recovery',new Date().toISOString().replace(/[:.]/g,'-')+'-bounded-'+target.slice(0,8));mkdirSync(dir,{recursive:true,mode:0o700});
 const backup=join(dir,'original.jsonl'),candidate=join(dir,'candidate.jsonl');writeFileSync(backup,original,{mode:0o600});writeFileSync(candidate,original,{mode:0o600});
 const manifest:any={at:new Date().toISOString(),state:'preparing',sessionId:target,source,originalSha256:digest(original),backup,candidate,originalEntries:before.length,provider:s.provider,model:s.model,thinking:s.thinking,originalTaskReplayed:false};const manifestPath=join(dir,'manifest.json');save(manifestPath,manifest);
 const rpc=new PiRpc(config,workspace.path,candidate,s.provider,s.model,s.thinking);let failure='',toolEvents=0;rpc.on('event',(event:any)=>{if(event.type==='tool_execution_start')toolEvents++;if(event.type==='pa_compaction_failure'){failure=event.error;console.log(JSON.stringify({phase:'failed',code:event.code,error:failure}));}if(event.type==='pa_compaction_progress')console.log(JSON.stringify({phase:event.phase,completed:event.completed,total:event.total,calls:event.calls,hits:event.hits,stopReason:event.stopReason,outputCharacters:event.outputCharacters,outputTokens:event.outputTokens,contentTypes:event.contentTypes}));});rpc.on('fault',()=>{});
 try{
  const estimatedTokensBefore=SessionManager.open(candidate).buildSessionContext().messages.reduce((n:number,m:any)=>n+estimateTokens(m),0);
  const initial=await rpc.request('get_state');const result=await rpc.request('compact',{},900000);await rpc.close();if(failure)throw Error(failure);
  const after=rows(candidate),checkpoints=after.filter((e:any)=>e.type==='compaction');const oldCount=before.filter((e:any)=>e.type==='compaction').length;const latest=checkpoints.at(-1);
  if(checkpoints.length!==oldCount+1||latest?.details?.version!=='pa-bounded-compaction-v1')throw Error('No verified new native checkpoint');
  if(!readFileSync(candidate).subarray(0,original.length).equals(original))throw Error('Original prefix was modified');
  if(!before.some((e:any)=>e.id===latest.firstKeptEntryId))throw Error('Checkpoint keep boundary does not reference original history');
  if(toolEvents)throw Error('Unexpected client tool event; do not commit');
  const reopened=SessionManager.open(candidate).buildSessionContext();const tokensAfter=reopened.messages.reduce((n:number,m:any)=>n+estimateTokens(m),0);
  if(!Number.isFinite(tokensAfter)||tokensAfter>=estimatedTokensBefore||tokensAfter>50000)throw Error('Reloaded context was not reduced to a usable size');
  if(initial.model.provider!==s.provider||initial.model.id!==s.model||initial.thinkingLevel!==s.thinking)throw Error('Recovery must preserve selected provider/model/thinking');
  if(digest(readFileSync(source))!==manifest.originalSha256)throw Error('Original session changed while preparing; no commit allowed');
  Object.assign(manifest,{state:'verified',candidateSha256:digest(readFileSync(candidate)),checkpointId:latest.id,firstKeptEntryId:latest.firstKeptEntryId,tokensBefore:estimatedTokensBefore,nativeReportedTokensBefore:result.tokensBefore,estimatedTokensAfter:tokensAfter,activeMessagesAfter:reopened.messages.length,summaryRequests:latest.details.calls,cacheHits:latest.details.cacheHits,receiptCount:latest.details.receiptCount,toolEvents:0,modelUnchanged:true});save(manifestPath,manifest);
  console.log('RECOVERY_COPY_VERIFIED',JSON.stringify({...manifest,manifestPath}));
 }catch(e:any){const error=failure||e.message;Object.assign(manifest,{state:'failed',error:String(error).replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]')});save(manifestPath,manifest);throw new Error(manifest.error);}finally{await rpc.close();}
}else{
 const manifestPath=resolve(target);if(!manifestPath.startsWith(resolve(config.dataDir,'recovery')+'/'))throw Error('Expected owned recovery manifest');const m=JSON.parse(readFileSync(manifestPath,'utf8'));
 if(m.state!=='verified')throw Error('Only a verified candidate can be applied');
 if(digest(readFileSync(m.source))!==m.originalSha256||digest(readFileSync(m.candidate))!==m.candidateSha256)throw Error('Session or candidate changed; refusing stale commit');
 let index=db();try{if(index.prepare(activeSQL).all().length)throw Error('Pi has active tasks; host must be idle for the final commit');const s:any=index.prepare('SELECT * FROM sessions WHERE id=?').get(m.sessionId);if(!s||s.pi_path!==m.source||s.provider!==m.provider||s.model!==m.model||s.thinking!==m.thinking)throw Error('Session identity or model changed');}finally{index.close();}
 if(process.platform!=='darwin')throw Error('This deployment command is for the reviewed Mac host');
 const domain=`gui/${process.getuid!()}`,label='dev.pi-anywhere.host',plist=join(homedir(),'Library/LaunchAgents',label+'.plist');if(!existsSync(plist))throw Error('Existing Pi host LaunchAgent not found');
 const plistHash=digest(readFileSync(plist));execFileSync('/bin/launchctl',['bootout',domain+'/'+label],{stdio:'pipe'});
 let stopped=false;for(let i=0;i<100;i++){try{execFileSync('/bin/launchctl',['print',domain+'/'+label],{stdio:'pipe'});}catch{stopped=true;break;}await new Promise(r=>setTimeout(r,100));}
 let committed=false;
 try{
  if(!stopped)throw Error('Pi host drain not confirmed');
  // No stale file replacement after the host drain; original transcript is append-only.
  if(digest(readFileSync(m.source))!==m.originalSha256)throw Error('Session changed before commit');
  index=db();try{if(index.prepare(activeSQL).all().length)throw Error('A task started during recovery');}finally{index.close();}
  const candidate=readFileSync(m.candidate),original=readFileSync(m.backup);if(!candidate.subarray(0,original.length).equals(original))throw Error('Candidate does not preserve original records');
  const tmp=m.source+'.recovery-'+randomUUID();writeFileSync(tmp,candidate,{mode:0o600});renameSync(tmp,m.source);committed=true;
  index=db(false);try{index.exec('BEGIN IMMEDIATE');index.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(Date.now(),m.sessionId);index.prepare('INSERT INTO events(session_id,run_id,type,data,created_at) VALUES(?,NULL,?,?,?)').run(m.sessionId,'pi',JSON.stringify({type:'compaction_end',reason:'manual',aborted:false,willRetry:false,result:{tokensBefore:m.tokensBefore,estimatedTokensAfter:m.estimatedTokensAfter}}),Date.now());index.prepare('INSERT INTO events(session_id,run_id,type,data,created_at) VALUES(?,NULL,?,?,?)').run(m.sessionId,'history_changed','{}',Date.now());index.exec('COMMIT');}catch(e){index.exec('ROLLBACK');throw e;}finally{index.close();}
  m.state='applied';m.appliedAt=new Date().toISOString();save(manifestPath,m);
 }finally{
  if(digest(readFileSync(plist))!==plistHash)throw Error('Pi host launcher changed concurrently; manual restart required');
  if(stopped){execFileSync('/bin/launchctl',['bootstrap',domain,plist],{stdio:'pipe'});execFileSync('/bin/launchctl',['kickstart',domain+'/'+label],{stdio:'pipe'});}
 }
 let healthy=false;for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${config.port}/api/health`,{signal:AbortSignal.timeout(1000)});if(r.ok){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,200));}
 console.log('RECOVERY_APPLIED',JSON.stringify({sessionId:m.sessionId,committed,healthy,backup:m.backup,tokensBefore:m.tokensBefore,estimatedTokensAfter:m.estimatedTokensAfter,originalTaskReplayed:false}));if(!healthy)throw Error('Checkpoint committed but host health unconfirmed; inspect host, do not rerun recovery');
}
