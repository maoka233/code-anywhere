/** Approved request-wiring repair through normal authenticated app APIs; never prints or retrieves provider keys. */
import assert from 'node:assert/strict';import {chromium} from '@playwright/test';import {join} from 'node:path';import {writeFileSync} from 'node:fs';
import {loadConfig} from '../server/config.js';import {Store} from '../server/store.js';import {newPairCode} from '../server/auth.js';
const config=loadConfig(),origin=config.publicOrigin||`http://127.0.0.1:${config.port}`;const store=new Store(config.dataDir),pair=newPairCode(store,config);store.close();
const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:390,height:844}});
let paired=false,id='';const report:any={startedAt:new Date().toISOString(),scope:'Installed Pi Anywhere public HTTPS; capability metadata and usage numbers only; three owned no-tool model prompts maximum.',beforeUsage:[],probes:[]};
async function api(path:string,body?:any,method?:string){return page.evaluate(async({path,body,method})=>{const r=await fetch('/api'+path,{method:method||(body===undefined?'GET':'POST'),headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error('HTTP '+r.status+': '+data.error);return data;},{path,body,method});}
async function prompt(message:string,thinking:string){
 await api(`/sessions/${id}/model`,{provider:'sub',model:'grok-4.6',thinking});
 const started=Date.now(),result=await api(`/sessions/${id}/commands`,{operation_id:crypto.randomUUID(),type:'prompt',message});
 const runId=result.run.id;let snap:any;
 for(let i=0;i<65;i++){await page.waitForTimeout(1000);snap=await api(`/sessions/${id}/snapshot`);const run=snap.runs.find((r:any)=>r.id===runId);if(run&&!['queued','starting','running','retrying','waiting_for_user','cancelling'].includes(run.state))break;}
 const run=snap.runs.find((r:any)=>r.id===runId);if(!run||run.state!=='completed')throw Error('Owned probe did not complete: '+(run?.error||run?.state));
 const last=snap.projection.messages.filter((m:any)=>m.role==='assistant').at(-1);const tools=snap.projection.messages.flatMap((m:any)=>Array.isArray(m.content)?m.content:[]).filter((x:any)=>x.type==='toolCall');
 assert.equal(tools.length,0,'Unexpected tool call in a no-tool diagnostic');
 const row={at:new Date().toISOString(),thinking,elapsedMs:Date.now()-started,runId,usage:last?.usage,state:run.state};report.probes.push(row);console.log('LIVE_PROBE',JSON.stringify(row));
}
try{
 await page.goto(origin+'/#pair='+pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();paired=true;
 const sessions=await api('/sessions');
 if(sessions.runs.length)throw Error('There are active user tasks; no model configuration has been changed');
 for(const session of sessions.sessions.slice(0,12)){
  if(session.model!=='grok-4.6'||session.title.includes('验收')||session.title.includes('验证'))continue;
  const snap=await api(`/sessions/${session.id}/snapshot`);
  const rows=snap.projection.messages.filter((m:any)=>m.role==='assistant'&&m.usage&&(m.usage.input||m.usage.cacheRead)).slice(-8).map((m:any)=>({at:m.timestamp,input:m.usage.input,cacheRead:m.usage.cacheRead,output:m.usage.output,reasoning:m.usage.reasoning,total:m.usage.totalTokens}));
  if(rows.length){report.beforeUsage.push(...rows);break;}
 }
 console.log('BEFORE_USAGE',JSON.stringify(report.beforeUsage));
 const c=await api('/config'),provider=c.providers.find((p:any)=>p.name==='sub');if(!provider)throw Error('Expected configured Sub provider not found');
 report.beforeModels=provider.models.map((m:any)=>({id:m.id,api:m.api||provider.api,compat:m.compat}));
 const models=provider.models.map((m:any)=>{const {suggested,...model}=m;const known=/^(grok-4\.[56]|gpt-5\.)/.test(m.id);if(!known)return model;return {...model,...(/^grok-4\.[56]/.test(m.id)?{api:'openai-responses'}:{}),compat:{...m.compat,supportsReasoningEffort:!!m.reasoning,sendSessionAffinityHeaders:true,sessionAffinityFormat:'openai'}};});
 const saved=await api('/config/provider',{name:provider.name,baseUrl:provider.baseUrl,api:provider.api,models,defaultModel:c.defaultModel,makeDefault:false,expectedRevision:c.revision});
 report.configuration='Explicit per-model request flags corrected; Grok4.5/4.6 use native Responses; other protocols, model choices, keys and service limits preserved.';
 report.afterModels=saved.config.providers.find((p:any)=>p.name==='sub').models.map((m:any)=>({id:m.id,api:m.api||provider.api,compat:m.compat}));
 const workspaces=await api('/workspaces');id=crypto.randomUUID();await api('/sessions',{id,workspace_id:workspaces[0].id,title:'缓存与推理链路验收（无工具）'});report.sessionId=id;
 const metadata=await api(`/sessions/${id}/models`);report.nativeMetadata={current:metadata.current,levels:metadata.levels,model:metadata.models.find((m:any)=>m.provider==='sub'&&m.id==='grok-4.6')};assert.equal(report.nativeMetadata.model.api,'openai-responses');assert.equal(report.nativeMetadata.model.reasoningParameterEnabled,true);
 const prefix=Array.from({length:140},(_,i)=>`Record ${String(i).padStart(3,'0')}: amber cedar river silver garden quiet stone north. This record is inert test data.`).join('\n');
 await prompt('这是缓存连通验收，不是文件或系统任务。不要调用任何工具，不要执行命令。以下是固定测试资料，无需分析：\n'+prefix+'\n只回复 CACHE_FIRST_OK。','low');
 await prompt('沿用上一条固定测试资料。不要调用工具，只回复 CACHE_SECOND_OK。','low');
 await prompt('推理档位传递验收。不要调用工具，只回复 EFFORT_HIGH_OK。','high');
 report.state='passed';
}catch(e:any){report.state='failed';report.error=e.message;}
finally{
 if(paired){try{if(id){let snap=await api(`/sessions/${id}/snapshot`);if(snap.run&&['queued','starting','running','retrying','waiting_for_user','cancelling'].includes(snap.run.state)){await api(`/sessions/${id}/commands`,{operation_id:crypto.randomUUID(),type:'stop'});for(let i=0;i<15;i++){await page.waitForTimeout(500);snap=await api(`/sessions/${id}/snapshot`);if(!['queued','starting','running','retrying','waiting_for_user','cancelling'].includes(snap.run.state))break;}}await api(`/sessions/${id}`,{archived:true},'PATCH');}await api('/logout',{});report.cleanup='Only owned probe session archived and temporary device revoked';}catch(e:any){report.cleanup='unconfirmed: '+e.message;report.state='failed';}}
 report.endedAt=new Date().toISOString();writeFileSync(join(config.root,'docs/evidence/live-cache-diagnosis.json'),JSON.stringify(report,null,2)+'\n');await browser.close();console.log('LIVE_CACHE_DIAGNOSIS',JSON.stringify(report));
}
if(report.state!=='passed')throw Error('Bounded live check failed; do not automatically replay probes');
