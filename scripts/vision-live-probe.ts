/** Two bounded visual recognition calls using original Pi and existing configured
 * endpoints. Only image modality is enabled in a temporary private agent profile.
 * No credentials, pixels or private conversation content are logged. */
import{mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{createHash}from'node:crypto';
import{loadConfig,atomicJson}from'../server/config.js';import{PiRpc}from'../server/rpc.js';import{visionFixture}from'./vision-fixture.js';
if(!process.argv.includes('--live'))throw Error('Pass --live for at most two synthetic image recognition requests');
const cfg=loadConfig(),source=readFileSync(join(cfg.agentDir,'models.json'),'utf8'),saved=JSON.parse(source),picture=visionFixture();const report:any={at:new Date().toISOString(),sourceHash:createHash('sha256').update(source).digest('hex'),scope:'Original Pi, synthetic unlabeled PNG, no user conversation or tool request. Temporary input:image flag only; real model usage is incurred.',results:[]};
for(const[provider,id]of [['sub','grok-4.7'],['luna','gpt-5.6-luna']]){
 const p=saved.providers?.[provider],m=p?.models?.find((m:any)=>m.id===id);if(!p||!m){report.results.push({provider,model:id,state:'not-configured'});continue;}
 const dir=mkdtempSync(join(tmpdir(),'pa-live-vision-'));let rpc:PiRpc|undefined;let timer:ReturnType<typeof setTimeout>|undefined;
 const item:any={provider,model:id};const start=Date.now();
 try{
  const c=loadConfig({dataDir:dir,defaultProvider:provider,defaultModel:id,defaultThinking:'low'});
  atomicJson(join(c.agentDir,'models.json'),{providers:{[provider]:{...p,models:[{...m,input:['text','image']}]}}});atomicJson(join(c.agentDir,'settings.json'),{retry:{enabled:false,maxRetries:0,provider:{maxRetries:0,timeoutMs:65000}},httpIdleTimeoutMs:60000});
  rpc=new PiRpc(c,join(dir,'daily'),join(dir,'sessions','vision.jsonl'),provider,id,'low');let last:any,tools=0;
  const done=new Promise<void>((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Bounded image test exceeded80s')),80000);rpc!.on('event',e=>{if(e.type==='message_end'&&e.message?.role==='assistant')last=e.message;if(e.type==='tool_execution_start')tools++;if(e.type==='agent_settled')resolve();});rpc!.on('fault',reject);});
  const native=await rpc.request('get_state');item.nativeImageInput=native.model?.input?.includes('image');
  await rpc.request('prompt',{message:'请描述附图中从左到右两个图形各是什么颜色、什么形状。简短作答，不调用任何工具，不读取文件。',images:[{type:'image',mimeType:'image/png',data:picture.toString('base64')}]});await done;
  item.elapsedMs=Date.now()-start;item.toolCalls=tools;item.stopReason=last?.stopReason;item.answer=(last?.content||[]).filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('\n');item.usage=last?.usage;item.error=last?.errorMessage||undefined;
  item.state=tools===0&&last?.stopReason==='stop'&&/(红|red)/i.test(item.answer)&&/(三角|triangle)/i.test(item.answer)&&/(蓝|blue)/i.test(item.answer)&&/(圆|circle)/i.test(item.answer)?'passed':'failed';
 }catch(e:any){item.state='failed';item.error=String(e.message).slice(0,1000);}finally{clearTimeout(timer);await rpc?.close();rmSync(dir,{recursive:true,force:true});}
 report.results.push(item);console.log('VISION_RECOGNITION',JSON.stringify(item));
}
const path=join(cfg.root,'docs/evidence/compaction-images-20260922');mkdirSync(path,{recursive:true});writeFileSync(join(path,'live-vision.json'),JSON.stringify(report,null,2)+'\n');
if(report.results.some((r:any)=>r.state==='failed'))process.exitCode=1;
