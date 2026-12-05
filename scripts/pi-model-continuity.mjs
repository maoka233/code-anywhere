/** Request-only history projection at Pi's official context hook, before native
 * provider conversion. The JSONL, UI transcript, tools and agent loop are not
 * changed. In particular, foreign thinking must not become assistant prose. */
export const CONTINUITY_VERSION=1;
const identified=m=>m&&['provider','api','id'].every(k=>typeof m[k]==='string'&&m[k].length>0);
export function sameModel(message,model){
 return identified(model)&&message?.provider===model.provider&&message?.api===model.api&&message?.model===model.id;
}
export function prepareContinuity(messages,model){
 if(!Array.isArray(messages)||!identified(model))return {messages,removedThinking:0,affectedMessages:0};
 let removedThinking=0,affectedMessages=0;
 const projected=[];
 for(const message of messages){
  if(message?.role!=='assistant'||!Array.isArray(message.content)||sameModel(message,model)){
   projected.push(message);continue;
  }
  const content=message.content.filter(block=>block?.type!=='thinking');
  const removed=message.content.length-content.length;
  if(!removed){projected.push(message);continue;}
  removedThinking+=removed;affectedMessages++;
  // A reasoning-only foreign message is not an empty assistant turn. A tool
  // call alongside reasoning stays, with its original ID/args and result pair.
  if(content.length)projected.push({...message,content});
 }
 return {messages:removedThinking?projected:messages,removedThinking,affectedMessages};
}
export default function modelContinuity(pi){
 const emit=(ctx,event)=>{if(ctx.mode==='rpc')ctx.ui.setStatus(event.type,JSON.stringify(event));};
 pi.on('context',(event,ctx)=>{
  const result=prepareContinuity(event.messages,ctx.model);
  if(result.removedThinking)emit(ctx,{type:'pa_context_prepared',version:CONTINUITY_VERSION,
   removedThinking:result.removedThinking,affectedMessages:result.affectedMessages});
  return {messages:result.messages};
 });
 // Evidence of the actual provider lifecycle, not the host's elapsed timer.
 // No headers, keys, URLs, prompts or response text are logged.
 pi.on('before_provider_request',(_event,ctx)=>{
  const m=ctx.model;if(!identified(m))return;
  emit(ctx,{type:'pa_provider_request',state:'sending',provider:m.provider,model:m.id,api:m.api,at:Date.now()});
 });
 pi.on('after_provider_response',(event,ctx)=>{
  const m=ctx.model;if(!identified(m))return;
  emit(ctx,{type:'pa_provider_request',state:'responded',provider:m.provider,model:m.id,api:m.api,status:event.status,at:Date.now()});
 });
}
