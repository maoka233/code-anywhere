import test from 'node:test';import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,chmodSync,readFileSync} from 'node:fs';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';
import {networkEnvironment,networkPolicy,assertNetworkBootstrap,localBypass} from '../server/network.js';
import {loadConfig} from '../server/config.js';import {PiRpc} from '../server/rpc.js';
import {nativeAccountReader} from '../server/agy-account-monitor.js';import {runNativeControl} from '../server/agy-controls.js';
const run=promisify(execFile),policy={PI_ANYWHERE_PROXY_URL:'http://127.0.0.1:18080',PI_ANYWHERE_EGRESS:'wn'};
async function listen(server:Server){await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));return (server.address() as any).port as number;}
async function close(server:Server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
function scopedPolicy(){const before={...process.env};Object.assign(process.env,policy);return ()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);};}
test('fixed transport overrides conflicting upper/lower proxy variables without leaking configuration between apps',()=>{
 const base={HTTP_PROXY:'http://other',https_proxy:'http://other',NO_PROXY:'*',FOO:'keep',HOME:'/account'};const e=networkEnvironment(base,policy);assert.equal(e.HOME,'/account');assert.equal(e.FOO,'keep');assert.equal(e.https_proxy,policy.PI_ANYWHERE_PROXY_URL);assert.equal(e.HTTP_PROXY,e.HTTPS_PROXY);assert.equal(e.ALL_PROXY,e.HTTPS_PROXY);assert.equal(e.NO_PROXY,localBypass);assert.equal(e.NODE_USE_ENV_PROXY,'1');assert.equal(base.NO_PROXY,'*');assert.deepEqual(networkEnvironment(base,{}),base);assertNetworkBootstrap(e);assert.throws(()=>assertNetworkBootstrap({...e,NODE_USE_ENV_PROXY:undefined}),/启动环境/);
});
test('invalid, remote, credential-bearing, or missing fixed proxy never falls back to a system route',()=>{
 for(const url of ['', 'socks5://127.0.0.1:9','http://example.com:9','http://user:secret@127.0.0.1:9','http://127.0.0.1:9/path','http://127.0.0.1:9?x=1'])assert.throws(()=>networkEnvironment({},{...policy,PI_ANYWHERE_PROXY_URL:url}));
 assert.throws(()=>networkEnvironment({},{PI_ANYWHERE_EGRESS:'wn'}),/缺少代理/);assert.equal(networkPolicy(networkEnvironment({},policy)).target,'wn');
});
test('actual Node fetch and HTTP clients use the explicit proxy, HTTPS uses CONNECT, and loopback bypass stays local',async()=>{
 const seen:string[]=[];let local=0;const target=createServer((_q,r)=>{local++;r.end('local');}),proxy=createServer((q,r)=>{seen.push(q.url||'');r.end('via-proxy');});proxy.on('connect',(q,s)=>{seen.push('CONNECT '+q.url);s.end('HTTP/1.1 502 Fixture\r\nContent-Length:0\r\n\r\n');});const tp=await listen(target),pp=await listen(proxy);
 try{const env=networkEnvironment(process.env,{...policy,PI_ANYWHERE_PROXY_URL:'http://127.0.0.1:'+pp});const code=`const http=require('node:http');(async()=>{let a=await fetch('http://pa-network.invalid/one').then(r=>r.text());let b=await new Promise((res,rej)=>http.get('http://pa-network.invalid/two',r=>{let s='';r.on('data',c=>s+=c);r.on('end',()=>res(s));}).on('error',rej));let c=await fetch('http://127.0.0.1:${tp}/local').then(r=>r.text());let httpsFailed=false;try{await fetch('https://pa-network.invalid/three',{signal:AbortSignal.timeout(3000)})}catch{httpsFailed=true;}console.log(JSON.stringify({a,b,c,httpsFailed}));})().catch(e=>{console.error(e.message);process.exitCode=1;});`;const {stdout}=await run(process.execPath,['-e',code],{env,timeout:10000});assert.deepEqual(JSON.parse(stdout),{a:'via-proxy',b:'via-proxy',c:'local',httpsFailed:true});assert.equal(local,1);assert(seen.some(s=>s==='http://pa-network.invalid/one'));assert(seen.some(s=>s==='http://pa-network.invalid/two'));assert(seen.some(s=>s==='CONNECT pa-network.invalid:443'));
 }finally{await close(proxy);await close(target);}
});
test('failed explicit proxy does not retry by connecting directly to the requested endpoint',async()=>{
 let direct=0;const target=createServer((_q,r)=>{direct++;r.end('should-not-arrive');}),dead=createServer();const tp=await listen(target),port=await listen(dead);await close(dead);
 try{const env={...networkEnvironment(process.env,{...policy,PI_ANYWHERE_PROXY_URL:'http://127.0.0.1:'+port}),NO_PROXY:'',no_proxy:''};const {stdout}=await run(process.execPath,['-e',`fetch('http://127.0.0.1:${tp}/trap',{signal:AbortSignal.timeout(1500)}).then(()=>process.exit(2)).catch(()=>console.log('closed'));`],{env,timeout:5000});assert.match(stdout,/closed/);assert.equal(direct,0);}finally{await close(target);}
});
test('Pi supervisor and its verified bridge propagate proxy into an isolated RPC fixture',async()=>{
 const restore=scopedPolicy(),dir=mkdtempSync(join(tmpdir(),'pa-net-pi-'));let rpc:PiRpc|undefined;
 try{const bundle=join(dir,'pkg/dist/bundle');mkdirSync(join(bundle,'chunks'),{recursive:true});writeFileSync(join(dir,'pkg/package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'0.86.1',type:'module'}));
  for(const file of ['chunk-WIUZI2CJ.js','chunk-CMRUVXTE.js'])writeFileSync(join(bundle,'chunks',file),readFileSync(join('node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks',file)));
  const cli=join(bundle,'cli.js');writeFileSync(cli,`import readline from 'node:readline';readline.createInterface({input:process.stdin}).on('line',l=>{const r=JSON.parse(l);console.log(JSON.stringify({id:r.id,type:'response',success:true,data:{proxy:process.env.HTTPS_PROXY,lower:process.env.https_proxy,nodeProxy:process.env.NODE_USE_ENV_PROXY,local:process.env.NO_PROXY}}));});`);
  const config=loadConfig({dataDir:join(dir,'data'),root:resolve('.'),piCli:cli});rpc=new PiRpc(config,dir,join(dir,'unused.jsonl'),'','','off');rpc.on('exit',()=>{});const r=await rpc.request('get_state',{},6000);assert.equal(r.proxy,policy.PI_ANYWHERE_PROXY_URL);assert.equal(r.lower,r.proxy);assert.equal(r.nodeProxy,'1');assert.equal(r.local,localBypass);
 }finally{await rpc?.close();restore();rmSync(dir,{recursive:true,force:true});}
});
test('agy account reads and independent native controls receive the same fixed transport',async()=>{
 const restore=scopedPolicy(),dir=mkdtempSync(join(tmpdir(),'pa-net-agy-'));
 try{const exe=join(dir,'fake-agy.mjs'),home=join(dir,'account');mkdirSync(home);writeFileSync(exe,'#!'+process.execPath+'\nconsole.log(JSON.stringify({proxy:process.env.HTTPS_PROXY,nodeProxy:process.env.NODE_USE_ENV_PROXY,home:process.env.HOME,argv:process.argv.slice(2)}));\n');chmodSync(exe,0o700);const config=loadConfig({dataDir:join(dir,'data'),agyExecutable:exe} as any);const reader=nativeAccountReader(config,()=>home,()=>({...process.env,HOME:home,HTTPS_PROXY:'http://wrong:9'}));const read=await reader('A','models',new AbortController().signal),control=await runNativeControl(exe,['models'],dir,5000);for(const value of [JSON.parse(read.stdout),JSON.parse(control.stdout)]){assert.equal(value.proxy,policy.PI_ANYWHERE_PROXY_URL);assert.equal(value.nodeProxy,'1');}assert.equal(JSON.parse(read.stdout).home,home);
 }finally{restore();rmSync(dir,{recursive:true,force:true});}
});
test('Claude transport is applied after profile settings and installers preserve the saved network policy',()=>{
 const driver=readFileSync('server/claude-chat-driver.ts','utf8'),installer=readFileSync('scripts/install-mac.ts','utf8');assert.match(driver,/settings\.env=\{\.\.\.settings\.env,\.\.\.networkSettings\}/);assert.match(driver,/env:networkEnvironment\(\{\.\.\.process\.env,\.\.\.settings\.env/);assert.match(installer,/network-launch-env\.json/);assert.match(installer,/networkEnvironment\(\{\},savedNetwork\)/);
});
