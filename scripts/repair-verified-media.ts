import{readFileSync,writeFileSync,existsSync,mkdirSync}from'node:fs';import{join}from'node:path';import{createHash}from'node:crypto';
import type{Config}from'../server/config.js';import{atomicJson}from'../server/config.js';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const verified=[{provider:'sub',id:'grok-4.7',contextWindow:500000},{provider:'luna',id:'gpt-5.6-luna',contextWindow:272000}];
/** Exact combinations were image-recognition tested using the same endpoint/key.
 * No protocol, model name, reasoning, key, default, or unknown alias is changed. */
export function mediaRepairPlan(original:any){
 const next=structuredClone(original),changes:any[]=[];
 for(const v of verified){const m=next.providers?.[v.provider]?.models?.find((x:any)=>x.id===v.id);if(!m)continue;const before={input:m.input,contextWindow:m.contextWindow};
  if(!m.input?.includes('image'))m.input=[...new Set([...(m.input||['text']),'image'])];
  if(m.contextWindow===undefined)m.contextWindow=v.contextWindow;
  const after={input:m.input,contextWindow:m.contextWindow};if(JSON.stringify(before)!==JSON.stringify(after))changes.push({provider:v.provider,model:v.id,before,after});
 }
 return{next,changes};
}
export function prepareMediaRepair(config:Config){
 const path=join(config.agentDir,'models.json'),text=readFileSync(path,'utf8'),proofPath=join(config.root,'docs/evidence/compaction-images-20260922/live-vision.json');
 const proof=JSON.parse(readFileSync(proofPath,'utf8')),plan=mediaRepairPlan(JSON.parse(text));
 if(plan.changes.length){if(proof.sourceHash!==digest(text))throw Error('Upstream configuration changed since the vision test; no configuration repair applied.');for(const c of plan.changes)if(!proof.results.some((r:any)=>r.provider===c.provider&&r.model===c.model&&r.state==='passed'&&r.toolCalls===0))throw Error('Missing same-upstream vision evidence');}
 return()=>{
  if(digest(readFileSync(path,'utf8'))!==digest(text))throw Error('Model configuration changed during installation; original file preserved');
  let backup:string|undefined;
  if(plan.changes.length){backup=join(config.agentDir,'models.before-media-fix-20260922.json');if(!existsSync(backup))writeFileSync(backup,text,{mode:0o600,flag:'wx'});atomicJson(path,plan.next);}
  const out=join(config.root,'docs/evidence/compaction-images-20260922');mkdirSync(out,{recursive:true});
  const report={at:new Date().toISOString(),changes:plan.changes,configurationScope:'Only verified exact model input + absent contextWindow; unrelated metadata/credentials unchanged',backupCreated:!!backup};writeFileSync(join(out,'installed-model-repair.json'),JSON.stringify(report,null,2)+'\n');console.log('VERIFIED_MEDIA_CONFIGURATION',JSON.stringify(report));
 };
}
