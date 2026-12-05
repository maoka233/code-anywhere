import React,{memo,useMemo,useState} from 'react';
import {ChevronRight,LoaderCircle,Terminal,AlertCircle,Check,Clock} from 'lucide-react';
import type {ChatBlock,ChatMessage,ChatRun} from '../shared/claude-chat.js';
import {claudeActive} from '../shared/claude-chat.js';
import {toolSummary,toolArguments} from '../shared/tool-summary.js';
import './tool-activity-summary.css';
function Step({block,active}:{block:ChatBlock;active:boolean}){
 const [open,setOpen]=useState(false),label=toolSummary(block.name||'工具',block.input,block.inputText),waiting=block.output===undefined;
 return <details className={'cc-tool'+(block.error?' cc-error':'')} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{waiting?(active?<LoaderCircle className="spin" size={14}/>:<Clock size={14}/>):block.error?<AlertCircle size={14}/>:<Check size={14}/>}<span className="tool-action-label" title={label}>{label}</span><small>{waiting?(active?'处理中':'未收到结果'):block.error?'失败':'已返回'}</small><ChevronRight className="tool-disclosure" size={13}/></summary>
  {open&&<div className="tool-step-content"><div className="tool-meta-label">{block.name} · 调用参数</div><pre>{block.inputText&&!Object.keys(toolArguments(block.input,block.inputText)).length?block.inputText:JSON.stringify(toolArguments(block.input,block.inputText),null,2)}</pre><div className="tool-meta-label">执行结果</div><pre>{block.output===undefined?'尚未收到工具结果':block.output||'工具已返回，无文本输出'}</pre></div>}
 </details>;
}
export const ClaudeToolActivity=memo(function ClaudeToolActivity({messages,run}:{messages:ChatMessage[];run?:ChatRun|null}){
 const [open,setOpen]=useState(false),blocks=useMemo(()=>{
  const list:ChatBlock[]=[],ids=new Map<string,number>();
  for(const m of messages)for(const b of m.blocks){if(b?.type!=='tool')continue;const id=b.id;if(id&&ids.has(id)){const i=ids.get(id)!;list[i]={...list[i],...b};}else{if(id)ids.set(id,list.length);list.push(b);}}
  return list;
 },[messages]);
 const active=!!run&&claudeActive.includes(run.state)&&messages.some(m=>m.runId===run.id),pending=blocks.findLast(b=>b.output===undefined),latest=(active&&pending)||blocks.at(-1),failed=blocks.filter(b=>b.error).length;
 const label=latest?toolSummary(latest.name||'工具',latest.input,latest.inputText):'整理执行过程';
 const notes=messages.filter(m=>m.blocks.some(b=>b&&b.type!=='tool'));
 return <details className={'cc-tools cc-tool-activity'+(active?' is-working':'')} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary aria-label={(active?'正在处理':'执行记录')+'，'+blocks.length+' 次工具调用，点击展开'}>{active?<LoaderCircle className="spin" size={16}/>:<Terminal size={16}/>}<span className="tool-activity-heading"><span>{active?'正在处理':'执行记录'}</span><span className="tool-activity-summary" title={label}>{active&&pending?'当前：':'最近：'}{label}</span></span><small>{blocks.length} 次调用{failed>0&&` · ${failed} 次异常`}</small><ChevronRight className="tool-disclosure" size={15}/></summary>
  {open&&<div className="tool-activity-body">{blocks.map((b,i)=><Step key={b.id||i} block={b} active={active}/>)}{notes.length>0&&<details className="cc-activity-notes"><summary>过程说明与推理（{notes.length} 条）</summary>{notes.map(m=><div key={m.id} className="cc-activity-note">{m.parent&&<small>子代理过程</small>}{m.blocks.filter(b=>b&&b.type!=='tool').map((b,i)=>b.type==='image'?<a key={i} href={b.url} target="_blank" rel="noopener noreferrer"><img className="cc-image" src={b.url} alt="过程图片"/></a>:<details key={i} className={b.type==='thinking'?'cc-thinking':'cc-activity-prose'}><summary>{b.type==='thinking'?'查看推理':'执行说明'}</summary><div>{b.text}</div></details>)}</div>)}</details>}</div>}
 </details>;
});
