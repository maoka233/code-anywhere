import type {NativeAgyTrajectory,NativeAgyStep} from './agy-native-history.js';
import {nativeAgyText,canonicalNativeJson} from './agy-native-history.js';
import {createHash} from 'node:crypto';
import {agyQuotaExhausted} from './agy-continuity.js';
export interface AgyStopProof {inputKey?:string;lastRootKey?:string;fullyIdle:boolean;terminationReason?:string;}
export interface AgyTurnResultEvidence {
 decision:'native-success'|'historical-error-isolated'|'recovered-error-isolated'|'current-error'|'unverified';rawStatus:string;status:string;
 inputKey?:string;finalKey?:string;historicalErrorIndex?:number;currentErrorIndex?:number;recoveredErrorIndices?:number[];error?:string;
 usage?:Record<string,number>;usageScope?:'current-root-steps';
}
const normal=(v:unknown)=>typeof v==='string'?v.trim():'';
export function nativeStepErrors(s:NativeAgyStep):string[]{const e=s.errorMessage?.error||s.errorMessage;return e&&typeof e==='object'?[e.userErrorMessage,e.modelErrorMessage,e.shortError,e.message].filter(v=>typeof v==='string'&&v.trim()):[];}
const envelopeError=(result:any)=>normal(typeof result.error==='string'?result.error:result.error?.message);
/** Unlike rewind's payload fingerprint, result verification also depends on
 * execution IDs, status and model-use metadata. A changing proof cannot pass. */
export function agyResultFingerprint(t:NativeAgyTrajectory):string {
 return createHash('sha256').update(canonicalNativeJson({id:t.id,status:t.status,steps:t.steps})).digest('hex');
}
export function isIsolatedAgyError(e:AgyTurnResultEvidence):boolean {
 return e.decision==='historical-error-isolated'||e.decision==='recovered-error-isolated';
}
/** A native model-request EOF can be a recovered intermediate attempt.
 * Match the complete API transport envelope and known model endpoint; a tool,
 * SSH command or file read containing "EOF" is not evidence of API recovery. */
function nativeModelEof(message:string):boolean {
 const match=message.trim().match(/^API error \(attempt \d+\): request failed: Post "(https:\/\/[^"\s]+)": (?:unexpected )?EOF$/);
 if(!match)return false;
 try{
  const url=new URL(match[1]);
  return url.protocol==='https:'&&url.hostname.endsWith('.googleapis.com')&&
   url.pathname==='/v1internal:streamGenerateContent'&&!url.username&&!url.password&&!url.port&&!url.hash;
 }catch{return false;}
}
// Only typed native transport/capacity failures are recoverable here. Policy,
// permission, tool failures and unknown errors are not suppressed by prose.
function recoverableError(message:string):boolean {
 return agyQuotaExhausted(message)||/^The stream was interrupted(?:[.!]|$)/i.test(message)||/^(?:API error \(attempt \d+\): )?(?:UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED) \(code (?:503|504|429)\):/i.test(message)||nativeModelEof(message);
}

/** Only native model-usage records in this attempted input's root trajectory.
 * The CLI result counters cover the entire conversation, including old turns. */
export function nativeTurnUsage(steps:NativeAgyStep[]):Record<string,number>{
 const out:Record<string,number>={};const names:Record<string,string[]>={input_tokens:['inputTokens'],output_tokens:['outputTokens'],thinking_tokens:['thinkingTokens','thinkingOutputTokens'],cache_read_tokens:['cacheReadTokens','cachedInputTokens']};
 for(const step of steps){const u=step.metadata?.modelUsage;if(!u||typeof u!=='object')continue;for(const[key,aliases]of Object.entries(names)){const value=aliases.map(a=>u[a]).find(v=>v!==undefined);if(value===undefined)continue;const n=Number(value);if(!Number.isSafeInteger(n)||n<0)throw Error('本轮原生用量不是有效计数');out[key]=(out[key]||0)+n;}}
 if(Object.keys(out).length)out.total_tokens=(out.input_tokens||0)+(out.output_tokens||0);return out;
}
/** A conversation-wide ERROR is not a current-turn quota receipt. Success may
 * be recovered ONLY from a matching input, matching normal Stop and exact final
 * native answer, with no current error/pending step. Text length or words such
 * as "done" are never completion evidence. */
export function assessAgyTurnResult(result:any,t:NativeAgyTrajectory,inputKey:string|undefined,expectedInput:string|undefined,stop:AgyStopProof|undefined):AgyTurnResultEvidence {
 const rawStatus=String(result.status||'INVALID'),base:AgyTurnResultEvidence={decision:'unverified',rawStatus,status:rawStatus==='SUCCESS'?'SUCCESS':'UNVERIFIED',inputKey};
 if(!inputKey?.startsWith(t.id+':')||result.conversation_id&&result.conversation_id!==t.id)return {...base,error:'原生结束回执缺少可核对的本轮输入身份；未自动续接'};
 const index=Number(inputKey.slice(t.id.length+1)),input=t.steps[index];if(!Number.isSafeInteger(index)||index<0||input?.type!=='CORTEX_STEP_TYPE_USER_INPUT'||typeof expectedInput!=='string'||nativeAgyText(input)!==expectedInput)return {...base,error:'原生结束回执与本轮输入不一致；未自动续接'};
 const tail=t.steps.slice(index),usage=nativeTurnUsage(tail),evidence={...base,usage,usageScope:'current-root-steps' as const};
 const errors=tail.flatMap((s,i)=>nativeStepErrors(s).map(error=>({index:index+i,error}))),lastError=errors.at(-1);
 const finalIndex=t.steps.length-1,final=t.steps[finalIndex],answer=normal(final?.plannerResponse?.response),key=t.id+':'+finalIndex;
 const stable=t.status==='CASCADE_RUN_STATUS_IDLE'&&tail.every(s=>s.status==='CORTEX_STEP_STATUS_DONE'||s.status===undefined);
 const finalAnswer=final?.type==='CORTEX_STEP_TYPE_PLANNER_RESPONSE'&&final.status==='CORTEX_STEP_STATUS_DONE'&&answer&&!final.plannerResponse?.toolCalls?.length;
 if(rawStatus==='SUCCESS')return {...evidence,decision:'native-success',status:'SUCCESS',...(finalAnswer?{finalKey:key}:{})};
 if(rawStatus!=='ERROR')return evidence;
 const err=envelopeError(result),old=err?t.steps.slice(0,index).findLastIndex(s=>nativeStepErrors(s).some(e=>normal(e)===err)):-1;
 const sameExecution=!!input.metadata?.executionId&&input.metadata.executionId===final?.metadata?.executionId;
 const oneInput=!tail.slice(1).some(s=>s.type==='CORTEX_STEP_TYPE_USER_INPUT');
 const terminal=stop?.fullyIdle===true&&stop.terminationReason==='NO_TOOL_CALL'&&stop.inputKey===inputKey&&stop.lastRootKey===key;
 const complete=stable&&finalAnswer&&sameExecution&&oneInput&&terminal&&normal(result.response)===answer;
 if(lastError){
  // A terminal ERROR after the answer is still a failure. A recovered error
  // before the final answer is not, but needs all independent terminal proof.
  const canRecover=errors.every(e=>e.index>index&&e.index<finalIndex&&recoverableError(e.error)&&t.steps[e.index].metadata?.executionId===input.metadata?.executionId);
  const matchedEnvelope=!!err&&(old>=0||errors.some(e=>normal(e.error)===err));
  if(canRecover&&matchedEnvelope&&complete)return {...evidence,decision:'recovered-error-isolated',status:'SUCCESS',finalKey:key,recoveredErrorIndices:[...new Set(errors.map(e=>e.index))],...(old>=0?{historicalErrorIndex:old}:{})};
  // Do not mark quota exhausted or inject a continuation when later output
  // exists but recovery cannot be proven. Keep the exact error as evidence.
  if(canRecover&&finalAnswer)return {...evidence,status:'UNVERIFIED',currentErrorIndex:lastError.index,error:'本轮中途发生异常，随后已有回答，但正常结束尚未获充分确认；已保留回答，没有自动续接'};
  return {...evidence,decision:'current-error',status:'ERROR',currentErrorIndex:lastError.index,error:lastError.error};
 }
 if(old>=0&&complete)return {...evidence,decision:'historical-error-isolated',status:'SUCCESS',historicalErrorIndex:old,finalKey:key};
 return {...evidence,status:'UNVERIFIED',error:old>=0?'结束回执包含历史错误，但本轮完成状态未获充分确认；已保留回答，没有自动续接':'原生结束错误未能归属本轮；已保留回答，没有自动续接'};
}
export function isCurrentAgyQuota(e:AgyTurnResultEvidence){return e.decision==='current-error'&&agyQuotaExhausted(e.error);}
