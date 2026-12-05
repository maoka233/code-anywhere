import React from 'react';
import{LoaderCircle,CheckCircle2,AlertCircle,Square}from'lucide-react';
import type{CompactionStatus}from'../shared/types.js';
import './media-compaction.css';
export function CompactionNotice({value}:{value:CompactionStatus|undefined}){
 if(!value)return null;
 const title=value.state==='running'?'正在压缩上下文':value.state==='completed'?'上下文压缩完成':value.state==='cancelled'?'上下文压缩已停止':'上下文压缩失败';
 return <section className={'compaction-notice '+value.state} role="status">
  {value.state==='running'?<LoaderCircle size={17} className="spin"/>:value.state==='completed'?<CheckCircle2 size={17}/>:value.state==='cancelled'?<Square size={15}/>:<AlertCircle size={17}/>}
  <div><strong>{title}</strong>
   {value.state==='running'?<p>{value.reason==='manual'?'Pi 正在整理历史，不会重新执行原任务。':'Pi 正在整理较早的对话，完成后继续本次请求。可以使用“停止”取消。'}{value.progress&&` 已完成 ${value.progress.completed}/${value.progress.total} 块，其中复用 ${value.progress.hits} 块。`}{value.retry&&` 正在进行第 ${value.retry.attempt} 次压缩请求重试。`}</p>:value.state==='completed'?<p>{value.tokensBefore!==undefined&&value.estimatedTokensAfter!==undefined?`${value.tokensBefore.toLocaleString()} → 约 ${value.estimatedTokensAfter.toLocaleString()} tokens。`:''}原始会话记录仍保留。</p>:<p>{value.error||'原始对话和已经产生的文件改动均保留，不会自动重新提交整条任务。'}</p>}
  </div>
 </section>;
}
