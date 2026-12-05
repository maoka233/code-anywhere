import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadConfig,readJson } from '../server/config.js';
import {networkEnvironment} from '../server/network.js';
import { DatabaseSync } from 'node:sqlite';
import {verifyPiUiPhaseBridge} from './pi-ui-phase-bridge.mjs';
const config=loadConfig();if(process.platform!=='darwin')throw Error('This installer is for macOS');
if(!existsSync(join(config.root,'dist/server/index.js')))throw Error('Run npm run build first');
verifyPiUiPhaseBridge(config.piCli); // Reject unreviewed native metadata changes before touching the running host.
const stateFile=join(config.dataDir,'state.sqlite');
if(existsSync(stateFile)){const db=new DatabaseSync(stateFile,{readOnly:true});try{const row=db.prepare("SELECT count(*) AS n FROM runs WHERE state IN ('queued','starting','running','retrying','waiting_for_user','cancelling')").get() as {n:number};if(row.n)throw Error('There are active Pi Anywhere tasks. Stop or finish them before reinstalling the host.');}finally{db.close();}}
const repairMedia=process.argv.includes('--repair-verified-media')?(await import('./repair-verified-media.js')).prepareMediaRepair(config):null;
const label='dev.pi-anywhere.host',domain=`gui/${process.getuid!()}`,agents=join(homedir(),'Library/LaunchAgents');mkdirSync(agents,{recursive:true});
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const str=(s:string)=>`<string>${escape(s)}</string>`;const plist=join(agents,label+'.plist');
const savedNetwork=readJson<NodeJS.ProcessEnv>(join(config.dataDir,'network-launch-env.json'),{});
const networkEnv=networkEnvironment({},savedNetwork);
const networkXml=Object.entries(networkEnv).filter((entry):entry is [string,string]=>typeof entry[1]==='string').map(([k,v])=>'<key>'+escape(k)+'</key>'+str(v)).join('');
const nodeExecutable=['/opt/homebrew/bin/node','/usr/local/bin/node'].find(path=>existsSync(path))||process.execPath;
writeFileSync(plist,`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key>${str(label)}<key>ProgramArguments</key><array>${str(nodeExecutable)}${str(join(config.root,'dist/server/index.js'))}</array><key>WorkingDirectory</key>${str(config.root)}<key>EnvironmentVariables</key><dict><key>PATH</key>${str('/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:'+join(homedir(),'.local/bin')+':'+join(homedir(),'.cargo/bin'))}<key>PI_ANYWHERE_DATA</key>${str(config.dataDir)}${networkXml}</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer><key>AbandonProcessGroup</key><false/><key>StandardOutPath</key>${str(join(config.dataDir,'logs/host.log'))}<key>StandardErrorPath</key>${str(join(config.dataDir,'logs/host-error.log'))}</dict></plist>\n`,{mode:0o600});
execFileSync('/usr/bin/plutil',['-lint',plist],{stdio:'inherit'});
try{execFileSync('/bin/launchctl',['bootout',domain+'/'+label],{stdio:'pipe'});}catch{}
// launchd unload is asynchronous: a successful bootout can precede registry removal.
let unloaded=false;
for(let i=0;i<50;i++){try{execFileSync('/bin/launchctl',['print',domain+'/'+label],{stdio:'pipe'});}catch{unloaded=true;break;}await new Promise(resolve=>setTimeout(resolve,100));}
if(!unloaded)throw Error('Previous host has not finished unloading; no replacement started. Check its task and launchd state.');
await new Promise(resolve=>setTimeout(resolve,300));
try{repairMedia?.();}catch(error){
  // A rejected repair must not leave the owner's idle host stopped.
  execFileSync('/bin/launchctl',['bootstrap',domain,plist],{stdio:'inherit'});
  execFileSync('/bin/launchctl',['kickstart',domain+'/'+label],{stdio:'inherit'});throw error;
}
execFileSync('/bin/launchctl',['bootstrap',domain,plist],{stdio:'inherit'});execFileSync('/bin/launchctl',['kickstart',domain+'/'+label],{stdio:'inherit'});
let healthy=false;
for(let i=0;i<50;i++){try{const response=await fetch(`http://127.0.0.1:${config.port}/api/health`,{signal:AbortSignal.timeout(1000)});if(response.ok&&(await response.json() as any).product==='Pi Anywhere'){healthy=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
if(!healthy)throw Error('Host was registered but did not pass the health probe. Inspect the independent Pi Anywhere logs.');
console.log(`Installed ${label}; starts with the logged-in user's session. Existing Hermes and Webcode services are unchanged.`);
console.log(`UI: http://127.0.0.1:${config.port} · Pairing: npm run pair`);
