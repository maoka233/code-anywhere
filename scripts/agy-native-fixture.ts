import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {AgyHookBridge,installAgyHooks} from '../server/agy-hooks.js';
import {loadConfig} from '../server/config.js';
const executable=join(homedir(),'.local/bin/agy'),originalHome=homedir();
const base=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-native-hooks-'))),home=join(base,'home'),cwd=join(base,'project');
mkdirSync(join(home,'.gemini/antigravity-cli'),{recursive:true});mkdirSync(cwd);
writeFileSync(join(home,'.gemini/antigravity-cli/settings.json'),JSON.stringify({modelProvider:'gemini',permissions:{allow:['allow','deny','unscoped'].map(name=>'write_file('+join(cwd,name+'.txt')+')')}}));
process.env.HOME=home;installAgyHooks(loadConfig({dataDir:join(base,'data'),root:resolve('.')}));process.env.HOME=originalHome;
let mode='allow',callIssued=false,mainCalls=0;const observed:any[]=[];const requests:any[]=[];
const server=createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;const body=JSON.parse(raw||'{}');requests.push({url:req.url,body});
  const hasTools=body.tools?.some((t:any)=>(t.functionDeclarations||[]).length);
  let parts:any[]=[{text:'AGY_NATIVE_FIXTURE_DONE'}];
  if(hasTools){mainCalls++;if(!callIssued){callIssued=true;parts=[{functionCall:{name:'write_to_file',args:{TargetFile:join(cwd,mode+'.txt'),Overwrite:false,CodeContent:'fixture only',Description:'Isolated fixture file',toolSummary:'Fixture write',toolAction:'Writing fixture'}}}];}}
  const result={candidates:[{content:{role:'model',parts},finishReason:'STOP',index:0}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:5,totalTokenCount:17}};
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify(result)+'\n\n');
});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as any).port;
const results:any[]=[];
try{
  for(const selected of ['allow','deny','unscoped']){
    mode=selected;callIssued=false;mainCalls=0;const hooks:any[]=[];
    const bridge=new AgyHookBridge(async(input)=>{hooks.push(input);observed.push({mode:selected,input});return input.kind==='PreToolUse'?{decision:selected==='deny'?'deny':'allow',reason:'Native fixture decision'}:{};});await bridge.ready;
    const child=spawn(executable,['--input-format','stream-json','--output-format','stream-json','--print-timeout','50s'],{cwd,env:{...process.env,HOME:home,GEMINI_API_KEY:'fixture-not-a-real-key',GOOGLE_GEMINI_BASE_URL:`http://127.0.0.1:${port}`,...selected!=='unscoped'?{PI_ANYWHERE_AGY_SOCKET:bridge.path,PI_ANYWHERE_AGY_TOKEN:bridge.token}:{}},stdio:['pipe','pipe','pipe'],detached:true});
    let out='',stderr='';child.stdout.on('data',b=>{out+=b;});child.stderr.on('data',b=>{stderr+=b;});child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify({event:'user',message:{content:'Create the fixture file using the proposed tool. This is an isolated integration test.'}})+'\n');
    const timer=setTimeout(()=>{try{process.kill(-child.pid!,'SIGTERM');}catch{}},65000);
    const exit=await new Promise(r=>child.on('close',(code,signal)=>{clearTimeout(timer);r({code,signal});}));await bridge.close();
    const entry={mode:selected,exit,mainCalls,fileExists:existsSync(join(cwd,selected+'.txt')),hooks,out,stderr};results.push(entry);
    console.log(JSON.stringify({mode:selected,exit,mainCalls,fileExists:entry.fileExists,hookKinds:hooks.map(h=>h.kind),stderr:stderr.slice(-800)}));
  }
}finally{await new Promise<void>(r=>server.close(()=>r()));writeFileSync(join(base,'evidence.json'),JSON.stringify({results,observed,requests},null,2),{mode:0o600});console.log('EVIDENCE',join(base,'evidence.json'));}
assert.equal(results[0].fileExists,true,'A native allow Hook must permit the actual tool.');
assert.equal(results[1].fileExists,false,'A native deny Hook must prevent file creation.');
assert(results[0].hooks.some((h:any)=>h.kind==='PreToolUse'));
assert(results[0].hooks.some((h:any)=>h.kind==='Stop'));
assert.equal(results[2].hooks.length,0,'Unscoped CLI must never connect to the app bridge.');
assert.equal(results[2].fileExists,true,'An unscoped hook must not interfere with native permission rules.');
console.log('NATIVE_HOOK_FIXTURE_PASSED (actual CLI, simulated model; not a live account test)');
