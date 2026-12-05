import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,realpathSync,existsSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join,sep} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import type {Config} from './config.js';
import {Store} from './store.js';
import type {AgySession} from '../shared/agy.js';
import {AgyAttachments,type AgyImageBatch} from './agy-attachments.js';
import {verifyAgyMedia} from './agy-native-media.js';
import type {AgyDriver,AgyDriverContext} from './agy-driver.js';
import {canonicalNativeJson,type NativeAgyHistoryFactory,type NativeAgyHistoryConnection} from './agy-native-history.js';

export interface AgyAttachmentProbeReport {
  checks:string[];
  simulatedModelRequests:number;
  fatalTurnModelRequests:number;
}
export type IsolatedAgyDriverFactory=(context:AgyDriverContext)=>AgyDriver;

const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";
const sha256=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const IDLE='CASCADE_RUN_STATUS_IDLE';

function syntheticPng(size=16,seed=7):Buffer {
  const crc=(bytes:Buffer)=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
  const chunk=(name:string,data:Buffer)=>{const type=Buffer.from(name),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);type.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc(Buffer.concat([type,data])),out.length-4);return out;};
  const hdr=Buffer.alloc(13);hdr.writeUInt32BE(size);hdr.writeUInt32BE(size,4);hdr[8]=8;hdr[9]=2;
  const pixels=Buffer.alloc(size*(1+size*3));let state=seed;
  for(let y=0;y<size;y++)for(let x=0;x<size*3;x++){state=(Math.imul(state,1664525)+1013904223)>>>0;pixels[y*(1+size*3)+1+x]=state>>>24;}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}

function requestImages(body:any):Array<{role:string;mime:string;sha256:string;bytes:number}>{
  const out:Array<{role:string;mime:string;sha256:string;bytes:number}>=[];
  for(const content of body.contents||[]){
    for(const part of content.parts||[]){
      if(part.inlineData?.data){
        const bytes=Buffer.from(part.inlineData.data,'base64');
        out.push({role:String(content.role||''),mime:String(part.inlineData.mimeType||''),sha256:sha256(bytes),bytes:bytes.length});
      }
    }
  }
  return out;
}

/** Validate the installed CLI's actual Hook image carrier, local file attachment
 * visibility, native history media readback and PreInvocation fail-fast stop in
 * a disposable OS-isolated fixture. Zero owner credentials, history or external
 * model calls are used. */
export async function probeAgyAttachmentCompatibility(
  config:Config,executable:string,openDriver:IsolatedAgyDriverFactory,openControl:NativeAgyHistoryFactory,
):Promise<AgyAttachmentProbeReport>{
  if(process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec'))
    throw Error('此平台尚无已验证的原生图片通道隔离自检环境');
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-attachment-compat-')));
  chmodSync(dir,0o700);
  const data=join(dir,'data'),project=join(dir,'project'),temp=join(dir,'tmp'),home=join(dir,'home');
  for(const p of [data,project,temp,home,join(home,'.gemini/antigravity-cli')])mkdirSync(p,{recursive:true,mode:0o700});
  writeFileSync(join(home,'.gemini/antigravity-cli/settings.json'),JSON.stringify({modelProvider:'gemini',enableTelemetry:false}),{mode:0o600,flag:'wx'});
  const report:AgyAttachmentProbeReport={checks:[],simulatedModelRequests:0,fatalTurnModelRequests:0};
  const drivers=new Set<AgyDriver>(),clients=new Set<NativeAgyHistoryConnection>();
  const closedDrivers=new WeakMap<AgyDriver,Promise<void>>(),closedClients=new WeakMap<NativeAgyHistoryConnection,Promise<void>>();
  let store:Store|undefined;
  let expired=false,closing=false,stage='isolated-startup',cleanupError:unknown,mockError='';
  let phase=0,requests=0,fileToolIssued=false,attachedFilePath='';
  const observed:Array<{phase:number;main:boolean;images:ReturnType<typeof requestImages>;fileRead:boolean;systemContainsImage:boolean}>=[];
  const hookInjections:Record<number,number>={1:0,2:0,3:0,4:0};
  let fatalHookSeen=false;
  const end=Date.now()+180000;
  const check=()=>{if(expired||Date.now()>end){expired=true;throw Error('原生图片通道隔离自检超时');}};
  const closeDriver=(driver:AgyDriver)=>{
    let pending=closedDrivers.get(driver);
    if(!pending){pending=driver.close().then(()=>{drivers.delete(driver);});closedDrivers.set(driver,pending);}
    return pending;
  };
  const closeClient=(client:NativeAgyHistoryConnection)=>{
    let pending=closedClients.get(client);
    if(!pending){pending=client.close().then(()=>{clients.delete(client);});closedClients.set(client,pending);}
    return pending;
  };
  let stopping:Promise<void>|undefined;
  const stopOwned=()=>{
    if(!stopping)stopping=(async()=>{
      const actions:Array<Promise<unknown>>=[...[...drivers].map(closeDriver),...[...clients].map(closeClient)];
      const outcomes=await Promise.allSettled(actions);
      const failed=outcomes.find((o):o is PromiseRejectedResult=>o.status==='rejected');
      if(failed)throw failed.reason;
    })();
    return stopping;
  };
  const timer=setTimeout(()=>{
    expired=true;
    void stopOwned().catch(error=>{cleanupError=error;});
  },180000);
  timer.unref();
  const textMarker='ATTACHMENT_PROBE_FILE_9f3a';
  const model:Server=createServer(async(req,res)=>{
    try{
      if(closing||expired)throw Error('isolated attachment probe closed');
      let raw='',bytes=0;
      for await(const chunk of req){
        bytes+=chunk.length;if(bytes>8*1024*1024)throw Error('isolated attachment request too large');
        raw+=chunk.toString('utf8');
      }
      if(++requests>12)throw Error('isolated attachment request limit');
      const body=JSON.parse(raw||'{}');
      const declarations=Array.isArray(body.tools)?body.tools.flatMap((t:any)=>Array.isArray(t.functionDeclarations)?t.functionDeclarations:[]):[];
      const main=declarations.length>0;
      observed.push({
        phase,main,images:requestImages(body),
        fileRead:raw.includes(textMarker),
        systemContainsImage:JSON.stringify(body.systemInstruction||{}).includes('inlineData'),
      });
      const readTool=declarations.find((t:any)=>t.name==='read_file')||declarations.find((t:any)=>t.name==='view_file');
      let parts:any[]=[{text:'ATTACHMENT_PROBE_DONE_'+phase}];
      if(main&&phase===1&&readTool&&!fileToolIssued){
        fileToolIssued=true;
        parts=[{functionCall:{
          name:readTool.name,
          args:readTool.name==='read_file'
            ?{Path:attachedFilePath}
            :{AbsolutePath:attachedFilePath,toolSummary:'Read isolated attachment',toolAction:'Reading attachment'},
        }}];
      }
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('data: '+JSON.stringify({
        candidates:[{content:{role:'model',parts},finishReason:'STOP',index:0}],
        usageMetadata:{promptTokenCount:14,candidatesTokenCount:5,totalTokenCount:19},
      })+'\n\n');
    }catch(error){
      mockError=error instanceof Error?error.message:'isolated attachment model failed';
      if(!res.headersSent)res.writeHead(400,{'Content-Type':'application/json'});
      res.end(JSON.stringify({error:'isolated attachment compatibility fixture rejected request'}));
    }
  });
  model.requestTimeout=15000;model.headersTimeout=15000;
  let failure:unknown;
  try{
    await new Promise<void>((resolve,reject)=>{model.once('error',reject);model.listen(0,'127.0.0.1',resolve);});
    const port=(model.address() as {port:number}).port;
    const deniedReads=[join(homedir(),'.gemini'),join(homedir(),'.config/gcloud'),join(config.dataDir,'agy-accounts')]
      .filter(p=>p!==dir&&!dir.startsWith(p+sep));
    const denyReadClause=deniedReads.length?'(deny file-read* '+deniedReads.map(p=>'(subpath '+JSON.stringify(p)+')').join(' ')+')':'';
    const profile='(version 1)(allow default)(deny file-write*)'+
      '(allow file-write* (subpath '+JSON.stringify(dir)+') (literal "/dev/null"))'+
      '(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))'+
      '(allow network-outbound (remote unix-socket))'+denyReadClause;
    const wrapper=join(dir,'isolated-agy');
    writeFileSync(wrapper,
      '#!/bin/sh\n'+
      'exec /usr/bin/sandbox-exec -p '+quote(profile)+' /usr/bin/env -i '+
      'HOME='+quote(home)+' PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin '+
      'TMPDIR='+quote(temp)+' SSH_CONNECTION=pi-anywhere-isolated-attachments NO_COLOR=1 '+
      'GEMINI_API_KEY=fixture-only GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:'+port+' '+
      'HTTP_PROXY=http://127.0.0.1:1 HTTPS_PROXY=http://127.0.0.1:1 ALL_PROXY=http://127.0.0.1:1 '+
      'NO_PROXY=127.0.0.1,localhost,::1 '+
      'PI_ANYWHERE_AGY_SOCKET="$PI_ANYWHERE_AGY_SOCKET" PI_ANYWHERE_AGY_TOKEN="$PI_ANYWHERE_AGY_TOKEN" '+
      quote(executable)+' "$@"\n',{mode:0o700,flag:'wx'});
    const isolated:Config&{agyExecutable:string;agyInitializationMs:number}={
      ...config,dataDir:data,agentDir:join(data,'agent'),publicOrigin:'',port:0,
      agyExecutable:wrapper,agyInitializationMs:30000,
    };
    store=new Store(data);
    const attachments=new AgyAttachments(isolated,store);
    const openHistory:NativeAgyHistoryFactory=async ctx=>{
      check();
      if(ctx.config!==isolated||ctx.cwd!==project||ctx.home!==home)throw Error('原生图片兼容自检上下文越界');
      const client=await openControl(ctx);clients.add(client);
      if(expired||closing){await closeClient(client);check();throw Error('原生图片自检已关闭');}
      return client;
    };
    const now=Date.now(),session:AgySession={
      id:randomUUID(),workspace_id:randomUUID(),title:'Isolated attachment compatibility check',
      native_id:null,model:'',effort:'auto',permission_mode:'bypass',archived:0,
      created_at:now,updated_at:now,revision:0,
    };
    const pngA=syntheticPng(256,71),pngB=syntheticPng(16,93),pngC=syntheticPng(24,103);
    assert(pngA.length>65536);
    const one=attachments.upload(session.id,randomUUID(),'large.png','image/png',pngA);
    const two=attachments.upload(session.id,randomUUID(),'second.png','image/png',pngB);
    const textUpload=attachments.upload(session.id,randomUUID(),'notes.txt','text/plain',Buffer.from(textMarker));
    attachedFilePath=attachments.row(session.id,textUpload.id).path;

    let nativeId='',result:any,driverFailure:Error|undefined;
    let activeBatch:AgyImageBatch|undefined,activeInput='';
    const driver1=openDriver({
      config:isolated,session,cwd:project,attachmentDirectory:attachments.directory(session.id),
      account:{id:randomUUID(),home},
      onEvent:event=>{if(event.event==='init')nativeId=event.conversation_id;if(event.event==='result')result=event.result;},
      onNotice:()=>{},
      onExit:error=>{if(error)driverFailure=Error('隔离图片执行器提前退出');},
      onHook:async input=>{
        if(input.kind==='PreInvocation'&&activeBatch&&!activeBatch.issued&&input.conversationId===nativeId){
          if(input.lastUserInput!==undefined&&input.lastUserInput!==activeInput)
            return {fatalError:'隔离自检图片与本轮输入不匹配'};
          const step=attachments.injection(session.id,activeBatch);
          activeBatch.issued=true;hookInjections[phase]=(hookInjections[phase]||0)+1;
          return {injectSteps:[step]};
        }
        if(input.kind==='PreToolUse'){
          const call=input.toolCall,target=call?.args.Path??call?.args.AbsolutePath;
          return call&&['read_file','view_file'].includes(call.name)&&String(target)===attachedFilePath
            ?{decision:'allow'}:{decision:'deny',reason:'Only isolated attachment file read is allowed'};
        }
        return {};
      },
    });
    drivers.add(driver1);
    const awaitTurn=async(label:string)=>{
      const deadline=Math.min(end,Date.now()+60000);
      while(!result&&!driverFailure&&Date.now()<deadline){check();await sleep(50);}
      if(driverFailure)throw driverFailure;
      assert.equal(result?.status,'SUCCESS',label+' did not complete');
      assert.equal(mockError,'');
    };

    stage='multi-image-and-file-turn';
    await driver1.ready;check();
    assert.match(nativeId,/^[a-f0-9-]{36}$/i);
    phase=1;result=undefined;
    const op1=randomUUID(),prepared1=attachments.prepare(session.id,'Inspect attached images and file.',[one.id,two.id,textUpload.id]);
    attachments.bind(prepared1.rows);
    const batch1=attachments.batch(op1,prepared1.rows)!;
    activeBatch=batch1;activeInput=prepared1.text;
    driver1.send(prepared1.text);
    await awaitTurn('phase-1');
    assert(observed.some(r=>r.phase===1&&r.images.some(i=>i.sha256===sha256(pngA)&&i.role==='user'&&i.mime==='image/png')));
    assert(observed.some(r=>r.phase===1&&r.images.some(i=>i.sha256===sha256(pngB)&&i.role==='user'&&i.mime==='image/png')));
    assert(!observed.some(r=>r.systemContainsImage),'image bytes must never enter systemInstruction');
    assert.equal(hookInjections[1],1);
    report.checks.push('multi-image-user-role');
    assert(fileToolIssued&&observed.some(r=>r.phase===1&&r.fileRead),'attached local file was not read through native file tool');
    report.checks.push('generic-file-read');

    stage='image-only-turn';
    phase=2;result=undefined;
    const three=attachments.upload(session.id,randomUUID(),'only.png','image/png',pngC);
    const op2=randomUUID(),prepared2=attachments.prepare(session.id,'',[three.id]);
    attachments.bind(prepared2.rows);
    const batch2=attachments.batch(op2,prepared2.rows)!;
    activeBatch=batch2;activeInput=prepared2.text;
    driver1.send(prepared2.text);
    await awaitTurn('phase-2');
    assert(observed.some(r=>r.phase===2&&r.images.some(i=>i.sha256===sha256(pngC)&&i.role==='user')));
    assert.equal(hookInjections[2],1);
    report.checks.push('image-only-turn');

    stage='text-continuation-turn';
    phase=3;result=undefined;activeBatch=undefined;activeInput='Continue with the previous images without new attachments.';
    driver1.send(activeInput);
    await awaitTurn('phase-3');
    assert.equal(hookInjections[3],0);
    assert(observed.some(r=>r.phase===3&&[sha256(pngA),sha256(pngB),sha256(pngC)].every(h=>r.images.some(i=>i.sha256===h))));
    report.checks.push('text-continuation-no-reinjection');
    await closeDriver(driver1);

    stage='native-history-media-readback';
    const history=await openHistory({config:isolated,cwd:project,home,nativeId});
    try{
      const first=await history.read(nativeId),second=await history.read(nativeId);
      assert.equal(first.status,IDLE);assert.equal(second.status,IDLE);
      assert.equal(second.fingerprint,first.fingerprint);
      assert.equal(canonicalNativeJson(second.steps),canonicalNativeJson(first.steps));
      assert.equal(verifyAgyMedia(second,batch1)?.images,2);
      assert.equal(verifyAgyMedia(second,batch2)?.images,1);
    }finally{await closeClient(history);}
    report.checks.push('native-history-media-readback');

    stage='fatal-hook-stops-before-model';
    phase=4;
    const session2:AgySession={...session,id:randomUUID(),native_id:null};
    const pngD=syntheticPng(20,211),four=attachments.upload(session2.id,randomUUID(),'tampered.png','image/png',pngD);
    const op4=randomUUID(),prepared4=attachments.prepare(session2.id,'Do not send text fallback.',[four.id]);
    attachments.bind(prepared4.rows);
    const batch4=attachments.batch(op4,prepared4.rows)!;
    const tamperedPath=attachments.row(session2.id,four.id).path;
    let exited4=false,nativeId4='';
    const driver2=openDriver({
      config:isolated,session:session2,cwd:project,attachmentDirectory:attachments.directory(session2.id),
      account:{id:randomUUID(),home},
      onEvent:event=>{if(event.event==='init')nativeId4=event.conversation_id;},
      onNotice:()=>{},
      onExit:()=>{exited4=true;},
      onHook:async input=>{
        if(input.kind==='PreInvocation'&&input.conversationId===nativeId4){
          writeFileSync(tamperedPath,'corrupted after admission');
          try{return {injectSteps:[attachments.injection(session2.id,batch4)]};}
          catch(error){fatalHookSeen=true;return {fatalError:error instanceof Error?error.message:String(error)};}
        }
        return {};
      },
    });
    drivers.add(driver2);
    await driver2.ready;check();
    driver2.send(prepared4.text);
    const haltDeadline=Math.min(end,Date.now()+25000);
    while(!exited4&&driver2.alive&&Date.now()<haltDeadline){check();await sleep(50);}
    await closeDriver(driver2);
    const fatalModelCalls=observed.filter(r=>r.phase===4&&r.main).length;
    assert(fatalHookSeen,'PreInvocation integrity check did not trigger');
    assert.equal(fatalModelCalls,0,'fatal PreInvocation must stop worker before any task-model request');
    report.fatalTurnModelRequests=fatalModelCalls;
    report.simulatedModelRequests=requests;
    report.checks.push('fatal-hook-stops-before-model');
  }catch(error){
    failure=Error('原生图片通道自动自检未通过（'+stage+'）：'+(error instanceof Error?error.message:String(error)));
  }finally{
    closing=true;clearTimeout(timer);
    try{await stopOwned();}catch(error){cleanupError=error;}
    const remaining=await Promise.allSettled([...[...drivers].map(closeDriver),...[...clients].map(closeClient)]);
    const failed=remaining.find((o):o is PromiseRejectedResult=>o.status==='rejected');
    if(failed)cleanupError=failed.reason;
    try{store?.close();}catch{}
    if(model.listening){
      model.closeAllConnections();
      await new Promise<void>(resolve=>model.close(()=>resolve()));
    }
    if(!cleanupError)rmSync(dir,{recursive:true,force:true});
  }
  if(cleanupError)throw Error('原生图片通道隔离自检进程退出未确认，临时数据已保留；未放行图片操作');
  if(failure)throw failure;
  check();
  return report;
}
