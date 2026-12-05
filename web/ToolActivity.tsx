import React,{memo,useMemo,useState} from 'react';
import {Check,ChevronRight,LoaderCircle,AlertCircle,Terminal} from 'lucide-react';
import type {NativeMessage,ToolRecord} from '../shared/types.js';
import type {DisplayMessage} from '../shared/conversation-view.js';
import {toolCalls,imageCount} from '../shared/conversation-view.js';
import {messageContent} from '../shared/message-content.js';
import {textOf} from '../shared/projection.js';
import {toolSummary} from '../shared/tool-summary.js';
import './tool-activity-summary.css';
import {NativeImages} from './ImageAttachments.js';
interface Step {id:string;name:string;args:any;result?:NativeMessage;record?:ToolRecord}
function StepDetail({step,sessionId}:{step:Step;sessionId:string}){
 const [open,setOpen]=useState(false),failed=step.result?.isError||step.record?.state==='failed',busy=!step.result&&step.record?.state==='running';
 return <details className={'activity-tool'+(failed?' error':'')} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{busy?<LoaderCircle className="spin" size={15}/>:failed?<AlertCircle size={15}/>:<Check size={15}/>}<span className="tool-action-label" title={toolSummary(step.name,step.args)}>{toolSummary(step.name,step.args)}</span><ChevronRight className="disclosure-chevron" size={14}/></summary>
  {open&&<div className="activity-tool-detail"><div className="activity-detail-label">调用参数</div><pre>{JSON.stringify(step.args||{},null,2)}</pre><div className="activity-detail-label">{busy?'实时输出':'执行结果'}</div><pre>{(step.result?textOf(step.result.content):step.record?.output)||'暂无文本输出'}</pre>{step.result&&<NativeImages message={step.result} sessionId={sessionId}/>}</div>}
 </details>;
}
export const ToolActivity=memo(function ToolActivity({items,records=[],running=false,status='',sessionId}:{items:DisplayMessage[];records?:ToolRecord[];running?:boolean;status?:string;sessionId:string}){
 const [open,setOpen]=useState(false);
 const {steps,images,notes}=useMemo(()=>{
  const map=new Map<string,Step>(),notes:{key:string;thinking:string;commentary:string;text:string}[]=[];let images=0;
  for(const {message:m,key} of items){images+=imageCount(m);if(m.role==='assistant'){
   const c=messageContent(m);if(c.text||c.thinking||c.commentary)notes.push({key,...c});
   for(const call of toolCalls(m)){const id=call.id||key+':'+map.size;map.set(id,{...map.get(id),id,name:call.name||'工具',args:call.arguments||{}});}
  }else if(m.role==='toolResult'){const id=m.toolCallId||key,old=map.get(id);map.set(id,{id,name:old?.name||m.toolName||'工具',args:old?.args||{},result:m});}}
  for(const record of records){const step=map.get(record.id);if(step)step.record=record;}
  return {steps:[...map.values()],images,notes};
 },[items,records,running]);
 const failed=steps.filter(s=>s.result?.isError||s.record?.state==='failed').length;
 const latest=(running&&steps.findLast(s=>!s.result&&s.record?.state==='running'))||steps.at(-1);const summary=latest?toolSummary(latest.name,latest.args):'整理执行过程';
 return <details className={'tool-activity'+(running?' is-working':'')} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary aria-label={(running?'正在处理':'执行记录')+'，'+steps.length+' 次工具调用，点击展开'}>{running?<LoaderCircle className="spin" size={16}/>:<Terminal size={16}/>}<span className="tool-activity-heading"><span className="activity-summary-title">{running?'正在处理':'执行记录'}</span><span className="tool-activity-summary" title={summary}>{running?'当前：':'最近：'}{summary}</span></span><span className="activity-summary-meta">{steps.length} 次调用{images>0&&` · ${images} 张图片`}</span>{failed>0&&<span className="activity-fail-count">{failed} 次异常</span>}<ChevronRight className="disclosure-chevron" size={15}/></summary>
  {open&&<div className="tool-activity-content">{running&&status&&<p className="activity-current-status">{status}</p>}{notes.map(n=><React.Fragment key={n.key}>{n.thinking&&<details className="thinking" data-content-kind="thinking"><summary>查看推理</summary><div>{n.thinking}</div></details>}{n.commentary&&<details className="thinking message-commentary" data-content-kind="commentary"><summary>执行说明</summary><div>{n.commentary}</div></details>}{n.text&&<div className="activity-prose">{n.text}</div>}</React.Fragment>)}{steps.map(s=><StepDetail key={s.id} step={s} sessionId={sessionId}/>)}
   {items.filter(i=>i.message.role==='assistant'&&imageCount(i.message)>0).map(i=><NativeImages key={i.key} message={i.message} sessionId={sessionId}/>)}
  </div>}
 </details>;
});
