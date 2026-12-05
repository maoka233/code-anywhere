import {join} from 'node:path';
import {homedir} from 'node:os';
import {compactBounded,SummaryCache,redact,COMPACTION_VERSION} from './compaction-core.mjs';

/** Standard Pi extension. Same implementation for ALL providers, including Luna.
 * Uses native firstKeptEntryId / appendCompaction; does not replace the agent loop.
 * No upstream keys are read by this extension: Pi's model registry owns authentication. */
export default function registerCompaction(pi){
 pi.on('session_before_compact',async(event,ctx)=>{
  const root=process.env.PI_CODING_AGENT_DIR||join(homedir(),'.pi','agent');
  const model=ctx.model;
  const emit=event=>{if(ctx.mode==='rpc')ctx.ui.setStatus(event.type,JSON.stringify(event));};
  try{
   if(!model)throw Error('没有选定压缩模型。');
   const scope=ctx.sessionManager.getSessionFile()||ctx.sessionManager.getSessionId();
   const result=await compactBounded({preparation:event.preparation,model,scope,signal:event.signal,focus:event.customInstructions||'',cache:new SummaryCache(join(root,'compaction-cache')),complete:(m,c,o)=>ctx.modelRegistry.streamSimple(m,c,o).result(),progress:state=>{
    ctx.ui.setStatus('compaction',`整理历史 ${state.completed}/${state.total} · 已复用 ${state.hits}`);
    emit({type:'pa_compaction_progress',version:COMPACTION_VERSION,...state});
   }});
   ctx.ui.setStatus('compaction',undefined);
   return {compaction:result};
  }catch(error){
   const message=redact(error?.message||'压缩失败。');
   ctx.ui.setStatus('compaction',undefined);
   if(!event.signal.aborted){
    ctx.ui.notify(`历史整理未完成：${message} 已完成分块保留，原会话未覆盖。`,'error');
    emit({type:'pa_compaction_failure',reason:event.reason,code:error?.code||'compaction_failed',error:message});
    // A before-compact exception is swallowed by pinned Pi's extension runner.
    // Explicit cancellation avoids falling back to the same oversized one-shot summary.
    // On automatic failure, the host closes only this RPC worker before preflight can
    // send the uncompressed prompt. Manual compact never continues a task.
    if(ctx.mode==='rpc'&&event.reason!=='manual')await new Promise(resolve=>{const t=setTimeout(resolve,3000);event.signal.addEventListener('abort',()=>{clearTimeout(t);resolve();},{once:true});});
   }
   return {cancel:true};
  }
 });
}
