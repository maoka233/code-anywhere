import {assertNetworkBootstrap} from './network.js';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, readPiVersion } from './config.js';
import { createApp } from './app.js';
import { newPairCode } from './auth.js';
assertNetworkBootstrap();
const config=loadConfig(),path=join(config.dataDir,'host.lock');
function alive(pid:number){try{process.kill(pid,0);return true;}catch(e:any){return e.code!=='ESRCH';}}
try{writeFileSync(path,JSON.stringify({pid:process.pid,at:Date.now()}),{flag:'wx',mode:0o600});}
catch(e:any){if(e.code!=='EEXIST')throw e;const owner=JSON.parse(readFileSync(path,'utf8'));if(alive(owner.pid))throw Error('Another Pi Anywhere host is already running; refusing two writers.');unlinkSync(path);writeFileSync(path,JSON.stringify({pid:process.pid,at:Date.now()}),{flag:'wx',mode:0o600});await new Promise(r=>setTimeout(r,1500));}
const release=()=>{try{if(JSON.parse(readFileSync(path,'utf8')).pid===process.pid)unlinkSync(path);}catch{}};
process.on('exit',release);
const {app,store}=await createApp(config);
if(!store.one('SELECT id FROM devices LIMIT 1')){newPairCode(store,config);console.log('Pairing link saved locally in pairing.txt (not written to logs).');}
await app.listen({host:config.host,port:config.port});
console.log(`Pi Anywhere 0.1.0 · Pi RPC ${readPiVersion(config)} · http://${config.host}:${config.port}`);
let closing=false;
for(const signal of ['SIGINT','SIGTERM']as const)process.on(signal,async()=>{if(closing)return;closing=true;await app.close();release();process.exit(0);});
