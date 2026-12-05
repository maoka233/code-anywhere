#!/usr/bin/env node
import {existsSync,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
export function assertOfflineBuild(root, dataDir, alive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}){
 const configFile=join(dataDir,'config.json'),lockFile=join(dataDir,'host.lock');
 if(!existsSync(configFile)||!existsSync(lockFile))return;
 const config=JSON.parse(readFileSync(configFile,'utf8')),lock=JSON.parse(readFileSync(lockFile,'utf8'));
 if(typeof config.root!=='string'||resolve(config.root)!==resolve(root))return;
 if(Number.isSafeInteger(lock.pid)&&lock.pid>0&&alive(lock.pid))throw Error('Pi Anywhere 正在使用这个目录的 dist。禁止直接覆盖运行中的版本；请运行 npm run build:agy-candidate，测试候选包后使用 scripts/deploy-agy-candidate.mjs 守卫部署。构建不等于上线。');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const root=resolve(import.meta.dirname,'..'),data=process.env.PI_ANYWHERE_DATA||join(homedir(),process.platform==='darwin'?'Library/Application Support/Pi Anywhere':'.local/share/pi-anywhere');assertOfflineBuild(root,data);
}
