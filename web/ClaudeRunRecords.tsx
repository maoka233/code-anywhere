import React from 'react';
import {Modal} from './Modal.js';
import type {ChatSnapshot} from '../shared/claude-chat.js';
import {runLabels} from '../shared/claude-chat.js';
import {runDuration,runTimingDetail} from '../shared/run-duration.js';
import {messageTime} from '../shared/claude-message-time.js';
/** Existing persisted task/message receipts only; opening records makes no
 * model request and does not start, resume or replay any execution. */
export function ClaudeRunRecords({snapshot,onClose}:{snapshot:ChatSnapshot;onClose:()=>void}){
 const run=snapshot.run,messages=snapshot.messages.filter(m=>m.runId===run?.id),tools=messages.flatMap(m=>m.blocks.filter(b=>b?.type==='tool'));
 return <Modal title="执行记录" onClose={onClose} className="cc-dialog cc-run-records" wide>
  {run?<><div className="run-history"><details open><summary><span className={'dot '+(['failed','interrupted'].includes(run.state)?'amber':'')}/>{runLabels[run.state]}<small>{runDuration(run)}</small></summary>
   <p className="cc-muted">本轮总耗时从服务端记录的开始到结束，包含模型等待、工具执行和等待确认；不按中间回复分别计时。仍在运行的独立后台任务不计入已结束的前台任务。</p>
   <dl className="cc-run-timing" title={runTimingDetail(run)}><dt>总耗时</dt><dd>{runDuration(run)}</dd><dt>开始</dt><dd>{run.started_at?<time dateTime={new Date(run.started_at).toISOString()}>{new Date(run.started_at).toLocaleString()}</time>:'未记录'}</dd><dt>结束</dt><dd>{run.ended_at?<time dateTime={new Date(run.ended_at).toISOString()}>{new Date(run.ended_at).toLocaleString()}</time>:'未记录'}</dd></dl>
   {messages.filter(m=>m.role==='user').map(m=><p key={m.id}>{m.blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n')}</p>)}
   <code>{run.id}</code>{run.error&&<p className="error-text">{run.error}</p>}
  </details></div>
  {tools.map((b,i)=><details className="cc-tool" key={b.id||i}><summary><span>{b.name||'工具'}</span><small>{b.error?'失败':b.output===undefined?'调用已记录':'已返回'}</small></summary><pre>{b.input?JSON.stringify(b.input,null,2):b.inputText}</pre>{b.output!==undefined&&<pre>{b.output}</pre>}</details>)}
  {snapshot.hasMore&&<p className="cc-muted">这里展示当前已加载的工具记录；任务总耗时使用完整的服务端起止记录，不受消息分页影响。</p>}
  <details className="cc-message-timing-details"><summary>消息时间明细</summary><p className="cc-muted">以下是消息记录时间，不是任务耗时。旧记录没有证据的完成时刻不会补造。</p>{messages.map(m=>{const timing=messageTime(m);return <div key={m.id} className="cc-timing-row"><span>{m.role==='user'?'用户':m.role==='assistant'?'Claude':'通知'}</span>{timing?<time dateTime={new Date(timing.at).toISOString()} title={timing.detail}>{timing.label} {new Date(timing.at).toLocaleString()}</time>:<span>未记录</span>}</div>;})}</details>
  </>:<p>这段历史没有可核对的任务起止记录，不根据消息时间推算耗时。</p>}
 </Modal>;
}
