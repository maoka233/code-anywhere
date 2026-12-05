import {deflateSync} from 'node:zlib';import {randomUUID} from 'node:crypto';import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import {FakeRpc} from './helpers.js';import {FakeChatDriver} from './claude-chat-helper.js';import {FakeAgyDriver} from './agy-helper.js';import {FakeNativeAgyHistory,historyStep,answerStep} from './agy-history-helper.js';
export function fixturePng(size=16,seed=7):Buffer {
 const crc=(bytes:Buffer)=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
 const chunk=(name:string,data:Buffer)=>{const type=Buffer.from(name),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);type.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc(Buffer.concat([type,data])),out.length-4);return out;};
 const hdr=Buffer.alloc(13);hdr.writeUInt32BE(size);hdr.writeUInt32BE(size,4);hdr[8]=8;hdr[9]=2;const pixels=Buffer.alloc(size*(1+size*3));let state=seed;
 for(let y=0;y<size;y++)for(let x=0;x<size*3;x++){state=(Math.imul(state,1664525)+1013904223)>>>0;pixels[y*(1+size*3)+1+x]=state>>>24;}
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
export async function waitAttachments(check:()=>boolean,ms=8000){const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('Attachment fixture wait timed out');await new Promise(r=>setTimeout(r,10));}}
export async function attachmentFixture(options:{root?:string;port?:number;listen?:boolean;version?:string;imageCompatible?:boolean}={}){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-attachments-'))),project=join(dir,'project');mkdirSync(project);const native=new FakeNativeAgyHistory(),drivers:FakeAgyDriver[]=[];
 const ctx=await createApp({dataDir:join(dir,'data'),root:options.root||process.cwd(),port:options.port||4463},(_c,_w,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>{
  const d=new FakeAgyDriver(c);(d as any).resultScope='conversation';drivers.push(d);
  if(options.imageCompatible===false)d.verifyImageTransport=async()=>{throw Error('当前原生 CLI 版本尚未验证图片通道，附件已保留，未发送文本降级任务');};
  d.ready=Promise.resolve().then(()=>{d.initialized=true;if(!native.values.has(d.nativeId))native.seed(d.nativeId,[]);c.onEvent({event:'init',conversation_id:d.nativeId,init:{tools:['read_file','run_command'],cwd:c.cwd}});return {version:options.version||'1.5.16',efforts:[],nativeId:d.nativeId};});
  d.send=message=>{d.sent.push(message);const steps=[...(native.values.get(d.nativeId)?.steps||[])],index=steps.length;steps.push({...historyStep(message),status:'CORTEX_STEP_STATUS_DONE',metadata:{executionId:'fixture-'+index}});native.seed(d.nativeId,steps);d.step=index+1;d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:index,step_type:'user_input',state:'DONE'}});};return d;
 });
 const nativeFactory=native.factory;
 ctx.agyChats.history.native=async context=>{const c=await nativeFactory(context);return {...c,previewRevert:async()=>({codeEditPreviews:[]}),revertInPlace:async(source,index,conversationOnly)=>{if(!conversationOnly)throw Error('This fixture supports conversation-only undo');native.seed(source.id,source.steps.slice(0,index+1));return {};}};};
 const archives=new Map<string,import('../server/agy-native-undo-backup.js').UndoArchiveManifest>();
 ctx.agyChats.nativeUndo.archive={capture:async(id,sessionId,members,view,files)=>{if(files.length)throw Error('Attachment fixture must not perform file undo');const value={id,sessionId,rootId:members[0].id,members:structuredClone(members),view:structuredClone(view),files:[],entries:[]};archives.set(id,value);return structuredClone(value);},load:id=>{const value=archives.get(id);if(!value)throw Error('Fixture backup absent');return structuredClone(value);},restore:async(value,files)=>{if(files)throw Error('No fixture file restore');for(const member of value.members)native.seed(member.id,member.trajectory.steps,member.trajectory.status);}};

 const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'Attachment fixture',project,Date.now());const session=ctx.agyChats.create({id:randomUUID(),workspace_id:wid,title:'附件测试'});
 const origin='http://127.0.0.1:'+(options.port||4463),pair=newPairCode(ctx.store,ctx.config),paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code}}),cookie=paired.cookies[0],headers={origin,cookie:cookie.name+'='+cookie.value};
 if(options.listen)await ctx.app.listen({host:'127.0.0.1',port:options.port||4463});
 async function finish(text='ATTACHMENT_FIXTURE_ANSWER',omitMedia=false){const d=drivers.at(-1)!;let steps=[...native.values.get(d.nativeId)!.steps];const index=steps.findLastIndex(s=>s.type==='CORTEX_STEP_TYPE_USER_INPUT'),input=d.sent.at(-1)!;
  const response=await d.ctx.onHook({kind:'PreInvocation',conversationId:d.nativeId,lastUserInput:input,workspacePaths:[project],invocationNum:0},new AbortController().signal);
  if(response.fatalError)throw Error(response.fatalError);
  if(!omitMedia)for(const step of response.injectSteps||[])if(step.systemMessage){const s=step.systemMessage;steps.push({type:'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',status:'CORTEX_STEP_STATUS_DONE',metadata:{executionId:'fixture-'+index},systemMessage:{message:'The following system message was injected by a PreInvocation hook:\n'+s.systemMessage,eventType:'hook_json_PreInvocation',media:s.media}});}
  const final=steps.length;steps.push({...answerStep(text),status:'CORTEX_STEP_STATUS_DONE',metadata:{executionId:'fixture-'+index,modelUsage:{inputTokens:12,outputTokens:5}}});native.seed(d.nativeId,steps);d.emit({event:'step_update',step_update:{conversation_id:d.nativeId,step_index:final,step_type:'agent_response',state:'DONE',text_delta:text}});
  await d.ctx.onHook({kind:'Stop',conversationId:d.nativeId,fullyIdle:true,terminationReason:'NO_TOOL_CALL'},new AbortController().signal);
  d.emit({event:'result',result:{conversation_id:d.nativeId,status:'SUCCESS',response:text,usage:{input_tokens:12,output_tokens:5}}});await waitAttachments(()=>!ctx.agyChats.active(session.id));return ctx.agyChats.snapshot(session.id);
 }
 const upload=(bytes=fixturePng(),name='fixture.png',mime='image/png',sid=session.id,id=randomUUID())=>ctx.agyChats.attachments.upload(sid,id,name,mime,bytes);
 return {...ctx,dir,project,session,wid,native,drivers,origin,headers,cookie,finish,upload,async cleanup(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}
