import type { NativeMessage, Projection } from './types.js';
export function textOf(content:any):string {if(typeof content==='string')return content;return (Array.isArray(content)?content:[]).filter((x:any)=>x?.type==='text'&&typeof x.text==='string').map((x:any)=>x.text).join('\n');}
export function safeMessage(m:any):NativeMessage {
  // UI reducers must not mutate the original Pi message or a previous snapshot.
  const content=typeof m.content==='string'?m.content:(Array.isArray(m.content)?m.content:[]).filter((x:any)=>x&&typeof x==='object').map((x:any)=>x.type==='image'?{type:'image',mimeType:x.mimeType}:x.type==='toolCall'?{...x,arguments:structuredClone(x.arguments||{})}:{...x});
  return {role:m.role,content,timestamp:m.timestamp,stopReason:m.stopReason,errorMessage:m.errorMessage,toolCallId:m.toolCallId,toolName:m.toolName,isError:m.isError,usage:m.usage};
}
export function emptyProjection(messages:NativeMessage[]=[]):Projection{return {messages,current:null,tools:[],queue:{steering:[],followUp:[]},ui:[],status:'就绪',updated_at:Date.now()};}
export function applyEvent(p:Projection,e:any,at=Date.now()){
  p.updated_at=at;
  if(e.type==='pa_task_activity'){p.activity=e.activity;return;}
  if(e.type==='extension_ui_request'&&['select','confirm','input','editor'].includes(e.method)){p.ui=p.ui.filter(x=>x.id!==e.id);p.ui.push({...e,expires_at:e.timeout?Date.now()+e.timeout:null});p.status='等待你确认';}
  if(e.type==='extension_ui_request'&&e.method==='notify')p.status=e.message||p.status;
  if(e.type==='extension_ui_request'&&e.method==='setStatus')p.status=e.statusText||p.status;
  if(e.type==='message_start')p.current=safeMessage(e.message);
  if(e.type==='message_update'){
    const d=e.assistantMessageEvent;if(!d)return;
    // Native 0.86 RPC sends deltas; SDK/older events can include an authoritative
    // partial. Use that snapshot OR its delta, never both (which doubles text).
    const snapshot=[e.message,d.partial,d.message,d.error].find(m=>m?.role==='assistant'&&Array.isArray(m.content));
    if(snapshot)p.current=safeMessage(snapshot);
    else if(p.current?.role==='assistant'&&Number.isInteger(d.contentIndex)&&d.contentIndex>=0&&d.contentIndex<10000){
      if(!Array.isArray(p.current.content))p.current.content=[];
      const blocks=p.current.content as any[],i=d.contentIndex;
      const textMeta={...(typeof d.textSignature==='string'?{textSignature:d.textSignature}:{}),...(['commentary','final_answer'].includes(d.phase)?{phase:d.phase}:{})};
      if(d.type==='text_start')blocks[i]={type:'text',text:'',...textMeta};
      if(d.type==='thinking_start')blocks[i]={type:'thinking',thinking:''};
      if(d.type==='text_delta'&&typeof d.delta==='string'){
        if(blocks[i]?.type!=='text')blocks[i]={type:'text',text:''};
        blocks[i]={...blocks[i],...textMeta,text:(blocks[i].text||'')+d.delta};
      }
      if(d.type==='thinking_delta'&&typeof d.delta==='string'){
        if(blocks[i]?.type!=='thinking')blocks[i]={type:'thinking',thinking:''};
        blocks[i]={...blocks[i],thinking:(blocks[i].thinking||'')+d.delta};
      }
      if(d.type==='text_end')blocks[i]={...(blocks[i]?.type==='text'?blocks[i]:{}),type:'text',...textMeta,text:typeof d.content==='string'?d.content:blocks[i]?.type==='text'?blocks[i].text||'':''};
      if(d.type==='thinking_end')blocks[i]={...(blocks[i]?.type==='thinking'?blocks[i]:{}),type:'thinking',thinking:typeof d.content==='string'?d.content:blocks[i]?.type==='thinking'?blocks[i].thinking||'':''};
      if(d.type==='toolcall_start')blocks[i]={type:'toolCall',id:d.id,name:d.toolName,arguments:{}};
      if(d.type==='toolcall_end'&&d.toolCall?.type==='toolCall')blocks[i]={...d.toolCall,arguments:structuredClone(d.toolCall.arguments||{})};
    }
    if(d.type==='text_delta'||d.type==='thinking_delta')p.status=d.type==='thinking_delta'?'模型正在推理':'模型正在输出';
    if(e.usage&&p.current)p.current.usage=e.usage;
  }
  if(e.type==='message_end'){p.messages.push(safeMessage(e.message));p.current=null;}
  if(e.type==='tool_execution_start'){p.status=`正在${e.toolName==='bash'?'执行命令':e.toolName==='read'?'读取文件':e.toolName==='edit'||e.toolName==='write'?'修改文件':'调用 '+e.toolName}`;p.tools.push({id:e.toolCallId,name:e.toolName,args:e.args||{},output:'',state:'running',started_at:Date.now()});}
  if(e.type==='tool_execution_update'){const t=p.tools.find(x=>x.id===e.toolCallId);if(t)t.output=textOf(e.partialResult?.content).slice(-32000);}
  if(e.type==='tool_execution_end'){const t=p.tools.find(x=>x.id===e.toolCallId);if(t){t.output=textOf(e.result?.content).slice(-64000);t.state=e.isError?'failed':'completed';t.ended_at=Date.now();}p.status='正在继续处理';}
  if(e.type==='queue_update')p.queue={steering:e.steering||[],followUp:e.followUp||[]};
  if(e.type==='agent_start')p.status=p.retry?`正在等待上游重试响应（${p.retry.attempt}/${p.retry.maxAttempts}）`:'正在等待模型响应';
  if(e.type==='auto_retry_start'){p.retry={attempt:e.attempt??e.attemptNumber??1,maxAttempts:e.maxAttempts??3,error:String(e.errorMessage||'上游暂时不可用'),nextAt:at+(e.delayMs||0)};p.status=`上游重试 ${p.retry.attempt}/${p.retry.maxAttempts}`;}
  if(e.type==='auto_retry_end'){p.retry=undefined;p.status=e.success?'正在继续处理':'上游重试已结束';}
  if(e.type==='compaction_start'){p.compaction={state:'running',reason:e.reason||'threshold',startedAt:at};p.status='Pi 正在压缩上下文';}
  if(e.type==='pa_compaction_progress'&&p.compaction?.state==='running'){p.compaction.progress={completed:e.completed,total:e.total,hits:e.hits};p.status=`整理历史 ${e.completed}/${e.total} · 已复用 ${e.hits}`;}
  if(e.type==='summarization_retry_scheduled'&&p.compaction?.state==='running'){p.compaction.retry={attempt:e.attempt??e.attemptNumber??1,nextAt:at+(e.delayMs||0)};p.status='上下文压缩请求正在重试';}
  if(e.type==='compaction_end'){
    const state=e.aborted?'cancelled':e.errorMessage||!e.result?'failed':'completed';
    p.compaction={state,reason:e.reason||p.compaction?.reason||'threshold',startedAt:p.compaction?.startedAt||at,endedAt:at,...(e.errorMessage?{error:String(e.errorMessage)}:{}),...(e.result?{tokensBefore:e.result.tokensBefore,estimatedTokensAfter:e.result.estimatedTokensAfter}:{})};
    p.status=state==='completed'?(e.reason==='manual'?'上下文已整理，可以继续对话':'上下文已整理，继续执行'):state==='cancelled'?'上下文压缩已停止':'上下文压缩失败，原记录保留';
  }
  if(e.type==='agent_settled'){p.status='本轮已结束';p.retry=undefined;}
}
export function compactWireEvent(e:any):any {
  if(e.type==='compaction_end')return {type:e.type,reason:e.reason,aborted:!!e.aborted,willRetry:!!e.willRetry,errorMessage:e.errorMessage,result:e.result?{tokensBefore:e.result.tokensBefore,estimatedTokensAfter:e.result.estimatedTokensAfter,usage:e.result.usage}:null};
  if(e.type==='agent_end')return {type:e.type,willRetry:e.willRetry};
  if(e.type==='turn_end')return {type:e.type};
  if(e.type==='message_start'||e.type==='message_end')return {...e,message:safeMessage(e.message)};
  if(e.type==='tool_execution_update'||e.type==='tool_execution_end'){
    const key=e.type==='tool_execution_end'?'result':'partialResult';
    return {...e,[key]:{...e[key],content:[{type:'text',text:textOf(e[key]?.content).slice(-64000)}]}};
  }
  return e;
}
