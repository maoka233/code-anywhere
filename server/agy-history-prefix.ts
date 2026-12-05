import {canonicalNativeJson,nativeAgyStepPayload,type NativeAgyTrajectory,type NativeAgyStep} from './agy-native-history.js';

export interface AgyLegacyPrefixProof {
 kind:'exact-prefix'|'native-cleared-prefix';
 steps:number;
 clearedSteps:number;
 legacyFingerprint:string;
 canonicalFingerprint:string;
}
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const equal=(a:unknown,b:unknown)=>canonicalNativeJson(a)===canonicalNativeJson(b);
/** A native CLEARED step can omit historical fields. Every value it still
 * retains must agree; this is not a text-similarity or shorter-history test. */
function retainedValues(original:any,current:any):boolean {
 if(equal(original,current))return true;
 if(Array.isArray(current))return Array.isArray(original)&&current.length===original.length&&current.every((v,i)=>retainedValues(original[i],v));
 if(current&&typeof current==='object')return !!original&&typeof original==='object'&&!Array.isArray(original)&&Object.keys(current).every(k=>Object.hasOwn(original,k)&&retainedValues(original[k],current[k]));
 return false;
}
function clearedIdentity(original:NativeAgyStep,current:NativeAgyStep):boolean {
 const before=original.metadata,after=current.metadata,source=before?.sourceTrajectoryStepInfo;
 if(!before||!after||!before.createdAt||!source||!UUID.test(String(source.cascadeId||''))||!Number.isSafeInteger(source.stepIndex??0)||Number(source.stepIndex??0)<0)return false;
 if(!equal(before.createdAt,after.createdAt)||!equal(source,after.sourceTrajectoryStepInfo))return false;
 if(before.executionId!==undefined&&(!before.executionId||!equal(before.executionId,after.executionId)))return false;
 const a=structuredClone(before),b=structuredClone(after);
 // A fork snapshot can precede the final native bookend by microseconds even
 // though its step is already DONE. Accept only an exact transition prefix
 // followed by that same terminal status, with a monotonic completion time.
 const oldTransitions=a.internalMetadata?.statusTransitions,newTransitions=b.internalMetadata?.statusTransitions;
 if(!equal(oldTransitions,newTransitions)){
  if(!Array.isArray(oldTransitions)||!oldTransitions.length||!Array.isArray(newTransitions)||newTransitions.length!==oldTransitions.length+1||!oldTransitions.every((v,i)=>equal(v,newTransitions[i])))return false;
  const last=newTransitions.at(-1),time=Date.parse(last?.timestamp),prior=Date.parse(oldTransitions.at(-1)?.timestamp);
  if(!['CORTEX_STEP_STATUS_DONE','CORTEX_STEP_STATUS_ERROR'].includes(last?.updatedStatus)||last.updatedStatus!==original.status||!Number.isFinite(time)||!Number.isFinite(prior)||time<prior)return false;
  if(!equal(a.completedAt,b.completedAt)){
   const oldTime=Date.parse(a.completedAt),newTime=Date.parse(b.completedAt);
   if(!Number.isFinite(oldTime)||!Number.isFinite(newTime)||newTime<oldTime||newTime>time)return false;
   delete a.completedAt;delete b.completedAt;
  }
  a.internalMetadata.statusTransitions=oldTransitions;
  b.internalMetadata.statusTransitions=oldTransitions;
 }
 return retainedValues(a,b);
}
/** Recognize only a preserved prefix or the CLI's explicit, identity-preserving
 * CLEARED projection of that prefix. The original full database is archived,
 * never reconstructed from the reduced canonical representation. */
export function agyLegacyForkPrefix(legacy:NativeAgyTrajectory,canonical:NativeAgyTrajectory):AgyLegacyPrefixProof|undefined {
 if(legacy.id!==canonical.id||!UUID.test(legacy.id)||legacy.status!=='CASCADE_RUN_STATUS_IDLE'||canonical.status!=='CASCADE_RUN_STATUS_IDLE'||!legacy.steps.length||legacy.steps.length>canonical.steps.length)return;
 let clearedSteps=0;
 for(let i=0;i<legacy.steps.length;i++){
  const before=legacy.steps[i],after=canonical.steps[i];
  if(nativeAgyStepPayload(before)===nativeAgyStepPayload(after)){
   if(['createdAt','executionId','sourceTrajectoryStepInfo'].some(key=>!equal(before.metadata?.[key],after.metadata?.[key])))return;
   continue;
  }
  if(after.status!=='CORTEX_STEP_STATUS_CLEARED'||!['CORTEX_STEP_STATUS_DONE','CORTEX_STEP_STATUS_ERROR','CORTEX_STEP_STATUS_CLEARED'].includes(before.status||'')||!clearedIdentity(before,after))return;
  if(after.type!==before.type&&after.type!=='CORTEX_STEP_TYPE_GENERIC')return;
  // User input identity includes every ordered text/media item. An erased or
  // changed user prompt/attachment is never treated as an equivalent prefix.
  if(before.type==='CORTEX_STEP_TYPE_USER_INPUT'&&(after.type!==before.type||!equal(before.userInput?.items,after.userInput?.items)))return;
  const payload=(s:NativeAgyStep)=>Object.fromEntries(Object.entries(s).filter(([k])=>!['metadata','type','status'].includes(k)));
  if(!retainedValues(payload(before),payload(after)))return;
  clearedSteps++;
 }
 return {kind:clearedSteps?'native-cleared-prefix':'exact-prefix',steps:legacy.steps.length,clearedSteps,legacyFingerprint:legacy.fingerprint,canonicalFingerprint:canonical.fingerprint};
}
