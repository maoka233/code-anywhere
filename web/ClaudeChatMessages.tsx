import {nativeRunPhase} from '../shared/native-run-phase.js';
import React,{memo,useState,useEffect} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Copy,Check,ChevronRight,LoaderCircle,RotateCcw,FileText,Download} from 'lucide-react';
import {CodeBlock} from './CodeBlock.js';
import {claudeConversationRows} from '../shared/claude-conversation-view.js';
import {agyConversationRows} from '../shared/agy-conversation-view.js';
import {ClaudeToolActivity} from './ClaudeToolActivity.js';
import {ClaudeVersionControls} from './ClaudeHistoryDialog.js';
import type {ClaudeHistoryVersion} from '../shared/claude-history.js';
import type {ChatMessage,ChatBlock,ChatRun} from '../shared/claude-chat.js';
import {messageTime} from '../shared/claude-message-time.js';
import {textIn,claudeActive} from '../shared/claude-chat.js';
import {runDuration,runElapsedSeconds} from '../shared/run-duration.js';
function link(url:string,id:string,engine:'claude'|'agy'='claude'){
 if(/^(https?:|mailto:|#)/i.test(url))return url;
 let p=url.replace(/^sandbox:/,'').replace(/^file:\/\//,'');try{p=decodeURIComponent(p);}catch{}
 if(p.startsWith('/api/'+engine+'-chat/'))return p;
 return `/api/${engine}-chat/${id}/file?path=${encodeURIComponent(p)}`;
}
function Tools({blocks}:{blocks:ChatBlock[]}){return <details className="cc-tools"><summary><ChevronRight size={15}/><span>执行记录</span><small>{blocks.length} 项操作{blocks.some(b=>b.error)?' · 有失败项':''}</small></summary><div>{blocks.map((b,i)=><details className="cc-tool" key={b.id||i}><summary><span>{b.name||'工具'}</span><small>{b.output===undefined?'调用已记录':b.error?'失败':'已返回'}</small></summary><pre>{b.input?JSON.stringify(b.input,null,2):b.inputText}</pre>{b.output!==undefined&&<pre>{b.output}</pre>}</details>)}</div></details>;}
interface HistoryActions {hiddenInputs?:string[];engine?:'claude'|'agy';onRewind?:(id:string)=>void;onEdit?:(id:string)=>void;onRegenerate?:(id:string)=>void;regeneratePromptId?:string;onVersion?:(id:string)=>void;versions?:ClaudeHistoryVersion[];disabled?:boolean;}
const Message=memo(function Message({message,sessionId,onRewind,onEdit,onRegenerate,regeneratePromptId,onVersion,versions,disabled,engine='claude'}:{message:ChatMessage;sessionId:string}&HistoryActions){
 const [copied,setCopied]=useState(false);const blocks=message.blocks.filter(Boolean),tools=blocks.filter(b=>b.type==='tool'),body=textIn(blocks),thinking=blocks.filter(b=>b.type==='thinking').map(b=>b.text).join('\n');
 const timing=messageTime(message);
 const content=<>{engine==='agy'&&message.agyTurn?.continuation&&body&&<p className="cc-muted">续接回复</p>}{thinking&&<details className="cc-thinking"><summary>查看推理</summary><div>{thinking}</div></details>}
  {body&&(message.live?<div className="cc-live">{body}<span className="cc-caret"/></div>:<div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={url=>link(url,sessionId,engine)} components={{pre:({children})=><CodeBlock>{children}</CodeBlock>,a:({href,children})=><a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,img:({src,alt})=><a href={src} target="_blank" rel="noopener noreferrer"><img className="cc-image" src={src} alt={alt||'结果图片'} loading="lazy"/></a>}}>{body}</ReactMarkdown></div>)}
  {blocks.filter(b=>b.type==='image').map((b,i)=><a href={b.url} target="_blank" rel="noopener noreferrer" key={i}><img className="cc-image" src={b.url} alt={b.name||'用户附件'} loading="lazy"/></a>)}
  {blocks.filter(b=>b.type==='file').map((b,i)=><a className="cc-attachment-file" href={b.url} download={b.name} key={b.id||i}><FileText size={20}/><span><strong>{b.name||'附件'}</strong><small>{b.size?Math.ceil(b.size/1024)+' KB':''}</small></span><Download size={16}/></a>)}
  {tools.length>0&&<Tools blocks={tools}/>}
  {!message.live&&<div className="cc-message-footer" title={timing?timing.label+' '+new Date(timing.at).toLocaleString()+' · '+timing.detail:undefined}>
   {message.undelivered&&<span className="cc-undelivered" title="启动失败或在发送前停止，原生会话没有收到这条消息">未送达</span>}
    {message.role==='user'&&!message.parent&&!message.undelivered&&onRewind&&<button type="button" className="cc-history-action" disabled={disabled} aria-label={engine==='agy'?'回退到这条 Antigravity 消息之前':'回退并编辑这条 Claude 消息'} onClick={()=>onRewind(message.id)}><RotateCcw size={14}/><span>{engine==='agy'?'回退到这里':'回退 / 编辑'}</span></button>}
   {message.role==='user'&&!message.parent&&!message.undelivered&&onEdit&&<button type="button" className="cc-history-action" disabled={disabled} aria-label="修改后重新发送这条 Antigravity 消息" onClick={()=>onEdit(message.id)}><RotateCcw size={14}/><span>修改后重新发送</span></button>}
   {versions&&onVersion&&<ClaudeVersionControls versions={versions} onSelect={onVersion} disabled={disabled}/>}
   {engine==='agy'&&regeneratePromptId&&onRegenerate&&message.role==='assistant'&&body&&<button type="button" className="cc-history-action" aria-label="重新生成 Antigravity 回复" disabled={disabled} onClick={()=>onRegenerate(regeneratePromptId)}><RotateCcw size={14}/><span>重新生成</span></button>}
   {message.role==='assistant'&&body&&<div className="cc-message-actions"><button aria-label={engine==='agy'?'复制 Antigravity 回答':'复制 Claude 回答'} onClick={()=>void navigator.clipboard.writeText(body).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1600);})}>{copied?<Check size={15}/>:<Copy size={15}/>}</button></div>}
  </div>}
 </>;
 if(message.parent)return <details className="cc-subagent"><summary>子代理记录</summary>{content}</details>;
 return <article className={'cc-message cc-'+message.role}>{content}</article>;
});
export const ClaudeMessages=memo(function ClaudeMessages({messages,sessionId,run,onRewind,onEdit,onRegenerate,onVersion,versions=[],disabled=false,engine='claude',hiddenInputs=[]}:{messages:ChatMessage[];sessionId:string;run?:ChatRun|null}&HistoryActions){
 const lastUser=messages.findLast(m=>m.role==='user')?.id;
 const prompts=new Map<string,string>(),replies=new Map<string,string>();for(const m of messages){if(m.role==='user'&&!m.parent&&!m.undelivered&&!prompts.has(m.runId))prompts.set(m.runId,m.id);if(m.role==='assistant'&&!m.parent&&textIn(m.blocks))replies.set(m.runId,m.id);}
 const rows=engine==='agy'?agyConversationRows(messages,hiddenInputs):claudeConversationRows(messages);
 return <>{rows.map(row=>row.kind==='activity'?<ClaudeToolActivity key={row.key} messages={row.messages} run={run}/>:<Message engine={engine} key={row.key} message={row.message} sessionId={sessionId} onRewind={onRewind} onEdit={onEdit} onRegenerate={onRegenerate} regeneratePromptId={(engine==='agy'&&!row.message.parent&&row.message.role==='assistant'||replies.get(row.message.runId)===row.message.id)?prompts.get(row.message.runId):undefined} onVersion={onVersion} versions={row.message.id===lastUser?versions:undefined} disabled={disabled}/>)}</>;
});
/** Only this small status line ticks. Completed text/Markdown never rerenders
 * because a task timer changes; offline elapsed freezes until resynchronization. */
export function ClaudeRunStatus({run,connected,background,archived=false,showStartupPhase=false}:{run:ChatRun|null;connected:boolean;background:number;archived?:boolean;showStartupPhase?:boolean}){
 const [clock,setClock]=useState(()=>({runId:run?.id,at:Date.now()})),running=!!run&&claudeActive.includes(run.state);
 useEffect(()=>{if(!running||!connected)return;setClock({runId:run?.id,at:Date.now()});const timer=setInterval(()=>setClock({runId:run?.id,at:Date.now()}),1000);return()=>clearInterval(timer);},[running,connected,run?.id]);
 const now=clock.runId===run?.id?clock.at:Date.now(),quiet=run?Math.max(0,Math.floor((now-run.last_activity)/60000)):0;
 const phase=nativeRunPhase(run,showStartupPhase);
 const label=running?(!connected?'状态待同步':phase):archived?'已归档 · 恢复后继续':background?'前台已结束':'准备就绪';
 const quietNote=running&&connected&&quiet>=2&&run?.state!=='waiting'?` · ${quiet} 分钟无新输出`:'';
 return <div className={'run-status cc-duration-status'+(!running&&!archived&&!background?' is-idle':'')} role="status" title={!connected&&running?'连接中断，耗时暂留在上次已显示的位置；重连后按同一任务起点继续核对':undefined}>
  <span className={'dot '+(!connected||quietNote?'amber':'')}/><span>{label}{quietNote}{background?` · ${background} 个后台任务`:''}</span>
  {running&&<span className="subtle" aria-label="本轮总耗时" data-duration-seconds={runElapsedSeconds(run,now)??undefined}>{runDuration(run,now)}</span>}
 </div>;
}
