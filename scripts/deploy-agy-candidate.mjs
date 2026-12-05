#!/usr/bin/env node
/** Guarded, Pi-Anywhere-only code swap. It never rolls user data backwards. */
import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync,writeFileSync,mkdirSync,cpSync,copyFileSync,renameSync,chmodSync,statfsSync} from 'node:fs';
import {join,resolve} from 'node:path';import {homedir} from 'node:os';import {execFileSync} from 'node:child_process';
const root=resolve(import.meta.dirname,'..'),candidate=join(root,'.wb-agy-20261004/release'),data=join(homedir(),'Library/Application Support/Pi Anywhere'),database=join(data,'state.sqlite');
const config=JSON.parse(readFileSync(join(data,'config.json'),'utf8'));
if(process.platform!=='darwin'||resolve(config.root)!==root)throw Error('This guarded deploy must run in the configured Mac source repository.');
if(!existsSync(join(candidate,'dist/server/agy-chat.js'))||!existsSync(join(candidate,'dist/web/index.html')))throw Error('Build and test the candidate first.');
const disk=statfsSync(root);if(Number(disk.bavail)*Number(disk.bsize)<512*1024*1024)throw Error('Less than 512 MiB free; refusing the staged code swap.');
// An existing recovery supervisor may be a system LaunchDaemon. Select it
// explicitly and verify its identity; never install or restart another service.
const service=process.env.PI_ANYWHERE_DEPLOY_SERVICE||'gui/'+process.getuid()+'/dev.pi-anywhere.host';
const serviceMatch=service.match(/^(gui\/\d+|system)\/([A-Za-z0-9._-]+)$/);
if(!serviceMatch)throw Error('Invalid explicit Pi Anywhere supervisor.');
const [,domain,label]=serviceMatch;
const plist=process.env.PI_ANYWHERE_DEPLOY_PLIST||join(homedir(),'Library/LaunchAgents',label+'.plist');
if(domain==='system'&&!process.env.PI_ANYWHERE_DEPLOY_PLIST)throw Error('System supervisor requires its verified existing plist path.');
const privileged=domain==='system'&&process.getuid()!==0;
function launchctl(args){return privileged?execFileSync('/usr/bin/sudo',['-n','/bin/launchctl',...args],{stdio:'pipe'}):execFileSync('/bin/launchctl',args,{stdio:'pipe'});}
const plistBytes=privileged?execFileSync('/usr/bin/sudo',['-n','/bin/cat',plist],{maxBuffer:1024*1024}):readFileSync(plist);
const agent=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:plistBytes,encoding:'utf8'}));
if(agent.Label!==label||agent.ProgramArguments?.[1]!==join(root,'dist/server/index.js')||agent.WorkingDirectory!==root)throw Error('The live host identity changed; recheck deployment rather than overwriting it.');
function assertSupervisorPid(pid){const actual=Number(launchctl(['print',service]).toString().match(/^\s*pid = (\d+)\s*$/m)?.[1]);if(!pid||actual!==pid)throw Error('Supervisor PID does not match the existing Pi host lock.');}
const origin=`http://127.0.0.1:${config.port||4317}`,stamp=new Date().toISOString().replace(/[:.]/g,'-'),backup=join(data,'backups','agy-'+stamp),stage=join(root,'.wb-agy-20261004','dist-next-'+stamp);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function alive(pid){try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
function lockPid(){try{return JSON.parse(readFileSync(join(data,'host.lock'),'utf8')).pid;}catch{return null;}}
function inspect(){const db=new DatabaseSync(database,{readOnly:true});try{
 const exists=table=>!!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table),active={},counts={};
 for(const table of ['runs','claude_chat_runs','agy_chat_runs'])if(exists(table))active[table]=Number(db.prepare(`SELECT count(*) n FROM ${table} WHERE state IN ('queued','starting','running','retrying','waiting','waiting_for_user','stopping','cancelling')`).get().n);
 if(exists('agy_oauth_logins'))active.agy_oauth_logins=Number(db.prepare("SELECT count(*) n FROM agy_oauth_logins WHERE state IN ('starting','waiting','submitting','cancelling')").get().n);
 if(exists('agy_accounts'))active.agy_legacy_logins=Number(db.prepare("SELECT count(*) n FROM agy_accounts WHERE state='login_pending'").get().n);
 if(exists('agy_chat_ops'))active.agy_history_changes=Number(db.prepare("SELECT count(*) n FROM agy_chat_ops WHERE state='pending' AND kind IN ('rewind','history-switch','route-prepare')").get().n);
 if(exists('agy_native_undo_ops'))active.agy_native_undo=Number(db.prepare("SELECT count(*) n FROM agy_native_undo_ops WHERE state IN ('prepared','dispatched','uncertain')").get().n);
 if(exists('agy_native_route_archives'))active.agy_history_recovery=Number(db.prepare("SELECT count(*) n FROM agy_native_route_archives WHERE state IN ('prepared','recovery-required')").get().n);
 if(exists('agy_control_ops'))active.agy_native_controls=Number(db.prepare("SELECT count(*) n FROM agy_control_ops WHERE state='pending'").get().n);
 for(const table of ['claude_chat_meta','agy_chat_meta'])if(exists(table)){let count=0;for(const row of db.prepare(`SELECT tasks FROM ${table}`).all()){const tasks=JSON.parse(row.tasks);count+=tasks.filter(t=>t.state==='running'||table==='agy_chat_meta'&&t.state==='observed').length;}active[table+'_background']=count;}
 for(const table of ['sessions','claude_chats','agy_chats','workspaces','runs','claude_chat_runs'])if(exists(table))counts[table]=Number(db.prepare(`SELECT count(*) n FROM ${table}`).get().n);
 return {active,counts};
}finally{db.close();}}
function assertIdle(){const value=inspect();if(Object.values(value.active).some(n=>n>0))throw Error('Deployment deferred: user work is still active. '+JSON.stringify(value.active));return value;}
async function health(requireAgy){try{const r=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1500)});const h=await r.json();return r.ok&&h.product==='Pi Anywhere'&&(!requireAgy||h.features?.clientConnectionRecovery==='quiet-resume-v1'&&h.features?.eventStreamScope==='engine-v1'&&h.features?.serviceWorkerUpdate==='content-version-no-store-v1'&&h.features?.sessionConcurrency==='independent-session-v1'&&h.features?.antigravityHistoryConflictRecovery==='verified-prefix-archive-v1'&&h.features?.antigravityStructuredChat==='official-stream-v1'&&h.features?.antigravityFunctions==='native-controls-v1'&&h.features?.antigravityNativeUndo==='same-id-preview-v1'&&h.features?.antigravityHistoryCompatibility==='auto-native-probe-v1'&&h.features?.antigravityAttachmentCompatibility==='auto-native-probe-v1'&&h.features?.antigravityTurnResults==='native-window-v1'&&h.features?.antigravityAnswerPresentation==='per-attempt-v1'&&h.features?.antigravityRecoveredTurns==='terminal-proof-v1'&&h.features?.antigravityRecoveredTransport==='native-model-eof-v1'&&h.features?.antigravityAttachments==='native-hook-media-v1'&&h.features?.claudeBackgroundLifecycle==='owned-process-v1'&&h.features?.modelLifecycleDeletion==='session-preserved-v1')?h:null;}catch{return null;}}
async function awaitHealth(requireAgy){for(let i=0;i<100;i++){const h=await health(requireAgy);if(h)return h;await sleep(250);}throw Error('Host did not pass the expected health check.');}
async function stopHost(){const pid=lockPid();assertSupervisorPid(pid);launchctl(['bootout',service]);stopped=true;for(let i=0;i<120;i++){if(!pid||!alive(pid))return;await sleep(250);}throw Error('Previous host has not exited; no replacement is started.');}
function startHost(){launchctl(['bootstrap',domain,plist]);}
const before=assertIdle(),oldPid=lockPid();if(!oldPid||!alive(oldPid)||!await health(false))throw Error('Cannot establish a healthy live baseline.');
assertSupervisorPid(oldPid);
console.log('LIVE_IDLE_BASELINE',JSON.stringify({...before,service}));
if(process.argv.includes('--check')){console.log('PREFLIGHT_ONLY: no service or code package was changed');process.exit(0);}
mkdirSync(backup,{recursive:true,mode:0o700});cpSync(join(candidate,'dist'),stage,{recursive:true});
writeFileSync(join(backup,'host.plist'),plistBytes,{mode:0o600});copyFileSync(join(data,'config.json'),join(backup,'config.json'));chmodSync(join(backup,'config.json'),0o600);
const db=new DatabaseSync(database);try{db.exec("VACUUM INTO '"+join(backup,'state.sqlite').replaceAll("'","''")+"'");}finally{db.close();}chmodSync(join(backup,'state.sqlite'),0o600);
writeFileSync(join(backup,'baseline.json'),JSON.stringify({at:new Date().toISOString(),oldPid,...before},null,2),{mode:0o600});
let stopped=false,swapped=false;
try{
 assertIdle(); // Staging/backup did not grant permission to interrupt new work.
 await stopHost();stopped=true;
 const last=assertIdle();for(const key of ['sessions','claude_chats','workspaces'])if(last.counts[key]!==before.counts[key])throw Error('User metadata changed during staging; baseline must be refreshed.');
 renameSync(join(root,'dist'),join(backup,'dist'));swapped=true;renameSync(stage,join(root,'dist'));
 startHost();const h=await awaitHealth(true),after=inspect();
 for(const key of ['sessions','claude_chats','workspaces'])if(after.counts[key]!==before.counts[key])throw Error('Pre-existing session/workspace count changed after deployment.');
 const report={state:'deployed',service,at:new Date().toISOString(),backup,oldPid,newPid:lockPid(),before,after,health:h,scope:'Pi Anywhere host and dist only; no Sub/Luna/Hermes/Webcode/tunnel change',nativeAccount:'Deployment submits no model requests; installed native route acceptance is recorded separately.'};
 writeFileSync(join(backup,'deployment.json'),JSON.stringify(report,null,2),{mode:0o600});writeFileSync(join(root,'.wb-agy-20261004/deployment.json'),JSON.stringify(report,null,2),{mode:0o600});console.log('DEPLOYED',JSON.stringify(report));
}catch(error){
 let rollback='not_needed';
 if(stopped){try{
   try{await stopHost();}catch{}
   if(swapped){if(existsSync(join(root,'dist')))renameSync(join(root,'dist'),join(backup,'failed-dist'));renameSync(join(backup,'dist'),join(root,'dist'));}
   startHost();await awaitHealth(false);rollback='previous_code_restored_user_database_preserved';
 }catch(e){rollback='rollback_needs_attention: '+String(e);}}
 writeFileSync(join(backup,'deployment-failure.json'),JSON.stringify({state:'failed',error:String(error),rollback,at:new Date().toISOString()},null,2),{mode:0o600});console.error('DEPLOYMENT_FAILED',String(error),rollback);process.exitCode=1;
}
