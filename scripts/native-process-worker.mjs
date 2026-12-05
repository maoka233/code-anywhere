#!/usr/bin/env node
/** Lifetime boundary only; never interprets native model/input/output data.
 * Own a private native process group. Forward signals even when this wrapper
 * was started without detached:true. Reap observed child groups on native exit
 * or parent death instead of waiting forever for inherited stdout pipes. */
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';import {writeFileSync,renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';import {resolve} from 'node:path';
const run=promisify(execFile),sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function processSnapshot(){
 const {stdout}=await run('/bin/ps',['-axo','pid=,ppid=,pgid=,uid=,lstart=,stat=,comm='],{encoding:'utf8',timeout:2000,maxBuffer:4*1024*1024,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
 return stdout.split('\n').flatMap(line=>{const m=line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\S+)\s+(.+)$/);return m?[{pid:+m[1],ppid:+m[2],pgid:+m[3],uid:+m[4],birth:m[5].replace(/\s+/g,' '),state:m[6],command:m[7]}]:[];});
}
const same=(a,b)=>a&&b&&a.pid===b.pid&&a.birth===b.birth&&a.uid===b.uid&&a.command===b.command;
export async function superviseNative(executable,args,{receipt}={}){
 if(!executable)throw Error('Native executable missing');
 const parent=process.ppid,posix=process.platform!=='win32',known=new Map(),ownedGroups=new Set();
 let childExited=false,childCode=null,childSignal=null,stopping=false,stopAt=0,reason='',sampleError=false,rootGroupDrained=false;
 const record=(state,extra={})=>{if(!receipt)return;try{const temp=receipt+'.tmp';writeFileSync(temp,JSON.stringify({contract:'native-process-v1',wrapperPid:process.pid,parentPid:parent,nativePid:child.pid,state,at:Date.now(),reason,...extra})+'\n',{mode:0o600});renameSync(temp,receipt);}catch{/* host independently requires this receipt; missing is not success */}};
 const child=spawn(executable,args,{env:process.env,stdio:['pipe','inherit','inherit'],detached:posix});
 if(child.pid)ownedGroups.add(child.pid);
 process.stdin.pipe(child.stdin);child.stdin.on('error',()=>{});process.stdin.on('error',()=>begin('stdin-error'));
 const begin=(why,signal='SIGTERM')=>{if(stopping)return;stopping=true;stopAt=Date.now();reason=why;if(!childExited)child.kill(signal);process.stdin.unpipe(child.stdin);child.stdin.end();record('stopping');};
 process.on('SIGTERM',()=>begin('signal-SIGTERM'));process.on('SIGINT',()=>begin('signal-SIGINT','SIGINT'));process.on('SIGHUP',()=>begin('signal-SIGHUP'));
 child.on('error',error=>{childExited=true;childCode=1;process.stderr.write('Cannot start native process: '+error.message+'\n');begin('spawn-error');});
 child.on('exit',(code,signal)=>{childExited=true;childCode=code;childSignal=signal;begin('native-exit');});
 async function observe(){
  if(!posix)return [];
  const rows=await processSnapshot(),byPid=new Map(rows.map(p=>[p.pid,p])),uid=process.getuid();
  // Keep exact observed identities across reparenting. A reused PID is never
  // added to an old ownership chain merely because it has the same number.
  const valid=new Set([...known.values()].filter(p=>same(p,byPid.get(p.pid))).map(p=>p.pid));
  if(child.pid&&!known.has(child.pid)&&!childExited){const p=byPid.get(child.pid);if(p&&p.uid===uid&&p.ppid===process.pid){known.set(p.pid,p);valid.add(p.pid);}}
  const liveGroups=new Set([...valid].map(id=>byPid.get(id).pgid));
  // The kernel-created private root group may outlive a very fast parent
  // before our first sample. Retain that group only until a fresh empty read.
  if(child.pid&&!rootGroupDrained){
   const root=byPid.get(child.pid);if(childExited&&root&&!same(known.get(child.pid),root))throw Error('Native PID identity changed before exit confirmation');
   if(!childExited||rows.some(p=>p.pgid===child.pid))liveGroups.add(child.pid);else rootGroupDrained=true;
  }
  let changed=true;while(changed){changed=false;for(const p of rows){if(p.uid!==uid||p.pid===process.pid||p.pid===parent||valid.has(p.pid))continue;
   if(valid.has(p.ppid)||liveGroups.has(p.pgid)&&ownedGroups.has(p.pgid)){known.set(p.pid,p);valid.add(p.pid);if(p.pgid===p.pid){ownedGroups.add(p.pgid);liveGroups.add(p.pgid);}changed=true;}
  }}
  const living=[...valid].map(id=>byPid.get(id)).filter(p=>!p.state.startsWith('Z'));return living;
 }
 record('running');
 while(true){
  if(process.ppid!==parent)begin('parent-exit');
  try{const living=await observe();sampleError=false;
   if(stopping){
    const elapsed=Date.now()-stopAt,signal=elapsed>=1200?'SIGKILL':'SIGTERM';
    // Signal descendants before parents, with fresh identity checks every pass.
    // This also covers native background Bash groups that detached from the CLI.
    for(const p of living.reverse())try{process.kill(p.pid,signal);}catch(e){if(e.code!=='ESRCH')sampleError=true;}
    if(childExited&&(!posix||living.length===0)&&!sampleError){record('closed',{exitCode:childCode,exitSignal:childSignal,remaining:[]});process.stdin.destroy();process.exit(childCode??(childSignal?130:0));}
    if(elapsed>6000){record('unconfirmed',{remaining:living.map(p=>({pid:p.pid,pgid:p.pgid,birth:p.birth}))});process.stderr.write('Native descendants did not confirm exit; retain the session ownership gate.\n');process.exit(125);}
   }
  }catch{sampleError=true;if(stopping&&Date.now()-stopAt>6000){record('unconfirmed',{observationFailed:true});process.exit(125);}}
  await sleep(stopping?70:400);
 }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);let receipt;if(args[0]==='--receipt'){receipt=args[1];args.splice(0,2);}await superviseNative(args.shift(),args,{receipt});
}
