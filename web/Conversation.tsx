import React,{memo,useMemo,useState} from 'react';
import ReactMarkdown,{type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Check,Copy,ChevronDown,ChevronLeft,ChevronRight,Terminal,Pencil,RotateCw} from 'lucide-react';
import type {Attachment,NativeMessage,Run,ToolRecord,MessageVersionControl} from '../shared/types.js';
import {messageContent} from '../shared/message-content.js';
import {messageUrl} from '../shared/output-media.js';
import {conversationRows,imageCount,toolCalls} from '../shared/conversation-view.js';
import {MessageStatus} from './MessageStatus.js';
import {MessageImages} from './ImageAttachments.js';
import {OutputImage,ImageLink} from './OutputImage.js';
import {ToolActivity} from './ToolActivity.js';
import {CodeBlock} from './CodeBlock.js';
interface CommonProps {runs:Run[];attachments:Attachment[];sessionId:string;workspacePath:string;disabled:boolean;onRevision:(kind:'edit'|'regenerate',entryId:string)=>void;versions?:Record<string,MessageVersionControl>;onVersion?:(id:string)=>void}
function imageHref(href:string):string|undefined{
 let path=href;try{path=new URL(href,'http://pi.local').searchParams.get('path')||href;}catch{}
 if(!/\.(?:png|jpe?g|gif|webp|avif|svg)(?:[?#]|$)/i.test(path))return;
 if(href.startsWith('/api/sessions/')&&href.includes('/file?'))return href+'&preview=1';
 if(/^https?:\/\//i.test(href))return href;
}
// Stable component identities keep an open code/image viewer alive when parent
// status, snapshot or composer state updates. Inline component functions remount it.
const markdownComponents:Components={pre:({children})=><CodeBlock>{children}</CodeBlock>,img:({src,alt})=><OutputImage src={typeof src==='string'?src:''} name={alt||'图片'}/>,a:({children,href})=>{const image=href&&imageHref(href);return image?<ImageLink src={image} name={typeof children==='string'?children:'图片'}>{children}</ImageLink>:<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;}};
const Message=memo(function Message({message,live=false,runs,attachments,sessionId,workspacePath,onRevision,disabled,versions,onVersion}:CommonProps&{message:NativeMessage;live?:boolean}){
 const [copied,setCopied]=useState(false),{text,thinking,commentary}=messageContent(message),calls=toolCalls(message),version=message.entryId?versions?.[message.entryId]:undefined;
 if(message.role!=='user'&&message.role!=='assistant')return null;
 if(message.role==='assistant'&&!text&&!thinking&&!commentary&&!calls.length&&!imageCount(message)&&!message.errorMessage&&message.stopReason!=='aborted'&&!live)return null;
 return <article className={message.role==='user'?'user-message':'assistant-message'}>
  {thinking&&<details className="thinking" data-content-kind="thinking"><summary>{live?'推理中':'查看推理'}<ChevronDown size={12}/></summary><div>{thinking}</div></details>}
  {commentary&&<details className="thinking message-commentary" data-content-kind="commentary"><summary>执行说明<ChevronDown size={12}/></summary><div>{commentary}</div></details>}
  {text&&(live?<div className="live-text">{text}<span className="caret"/></div>:<div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}
   urlTransform={(url,key)=>messageUrl(url,{sessionId,workspacePath},key==='src'?'image':'link')}
   components={markdownComponents}>{text}</ReactMarkdown></div>)}
  <MessageImages message={message} runs={runs} attachments={attachments} sessionId={sessionId}/>
  {calls.map((call:any)=><details className="tool-call" key={call.id}><summary><Terminal size={13}/><span>{call.name}</span><code>{call.arguments?.path||String(call.arguments?.command||'').slice(0,85)}</code></summary><pre>{JSON.stringify(call.arguments,null,2)}</pre></details>)}
  <MessageStatus message={message} runs={runs}/>
  {!live&&<div className="message-actions">{text&&message.role==='assistant'&&<button type="button" className="icon small" aria-label="复制回答" title="复制回答" onClick={()=>{navigator.clipboard.writeText(text).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1800);}).catch(()=>{});}}>{copied?<Check size={14}/>:<Copy size={14}/>}</button>}{message.entryId&&<button type="button" className="message-revise" aria-label={message.role==='user'?'编辑并重试':'重新回答'} disabled={disabled} title={disabled?'结束任务或恢复归档后可操作':'在当前会话内修改，旧内容保留为历史版本；不会回滚文件'} onClick={()=>onRevision(message.role==='user'?'edit':'regenerate',message.entryId!)}>{message.role==='user'?<Pencil size={13}/>:<RotateCw size={13}/>}<span>{message.role==='user'?'编辑并重试':'重新回答'}</span></button>}{version&&<span className="message-version" role="group" aria-label={message.role==='user'?'请求版本':'回答版本'}><button type="button" aria-label="上一个版本" title="查看上一个版本，不会执行任务" disabled={disabled||version.index===1} onClick={()=>onVersion?.(version.choices[version.index-2].id)}><ChevronLeft size={14}/></button><span aria-live="polite">{version.index} / {version.total}</span><button type="button" aria-label="下一个版本" title="查看下一个版本，不会执行任务" disabled={disabled||version.index===version.total} onClick={()=>onVersion?.(version.choices[version.index].id)}><ChevronRight size={14}/></button></span>}</div>}
 </article>;
});
const NO_TOOLS:ToolRecord[]=[];
/** Stable message props allow completed Markdown to skip token/timer renders. */
export const Conversation=memo(function Conversation({messages,current,tools,running,status,visibleCount,...common}:CommonProps&{messages:NativeMessage[];current:NativeMessage|null;tools:ToolRecord[];running:boolean;status:string;visibleCount:number}){
 const rows=useMemo(()=>conversationRows(messages.slice(-visibleCount),current,Math.max(0,messages.length-visibleCount)),[messages,current,visibleCount]);
 const last=rows.at(-1);
 return <>{rows.map(row=>row.kind==='message'?<Message key={row.key} {...common} message={row.item.message} live={row.item.live}/>:<ToolActivity key={row.key} items={row.items} sessionId={common.sessionId} records={row===last&&running?tools:NO_TOOLS} running={row===last&&running} status={status}/>)}</>;
});
