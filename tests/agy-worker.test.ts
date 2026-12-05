import test from 'node:test';import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
test('agy native worker stops its own process group after losing its host, without replay', {timeout:12000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-owner-test-')),started=join(dir,'started'),late=join(dir,'late'),pidFile=join(dir,'pid'),engine=join(dir,'engine.mjs'),host=join(dir,'host.mjs');
 writeFileSync(engine,`import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(started)},'started');setTimeout(()=>writeFileSync(${JSON.stringify(late)},'must not happen'),2000);setInterval(()=>{},10000);`);
 writeFileSync(host,`import{spawn}from'node:child_process';import{writeFileSync}from'node:fs';const worker=spawn(${JSON.stringify(process.execPath)},[${JSON.stringify(resolve('scripts/agy-worker.mjs'))},${JSON.stringify(process.execPath)},${JSON.stringify(engine)}],{detached:true,stdio:['pipe','ignore','ignore']});writeFileSync(${JSON.stringify(pidFile)},String(worker.pid));setInterval(()=>{},10000);`);
 const parent=spawn(process.execPath,[host],{stdio:'ignore'});let pid:number|undefined;
 try{const end=Date.now()+5000;while(!existsSync(started)&&Date.now()<end)await sleep(30);assert(existsSync(started),'test engine really started');pid=Number(readFileSync(pidFile,'utf8'));parent.kill('SIGKILL');await sleep(2700);assert.equal(existsSync(late),false,'orphaned native process must not continue performing work');}
 finally{parent.kill('SIGKILL');if(pid)try{process.kill(-pid,'SIGKILL');}catch{}rmSync(dir,{recursive:true,force:true});}
});
