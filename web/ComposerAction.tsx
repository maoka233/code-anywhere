import React,{useEffect,useRef,useState} from 'react';
import {ArrowUp,LoaderCircle,Square} from 'lucide-react';
interface Props {runId:string;running:boolean;cancelling:boolean;hasContent:boolean;canSend:boolean;sending:boolean;retry:boolean;onStop:()=>Promise<unknown>}
export function composerAction(running:boolean,cancelling:boolean,hasContent:boolean){return cancelling||running&&!hasContent?'stop':'send';}
/** The same fixed button stops an active run, or sends a newly typed follow-up.
 * Stopping never submits the form. A per-run latch prevents double dispatch. */
export function ComposerAction({runId,running,cancelling,hasContent,canSend,sending,retry,onStop}:Props){
 const [pending,setPending]=useState(''),latch=useRef('');
 useEffect(()=>{if(!running||latch.current!==runId){latch.current='';setPending('');}},[runId,running]);
 const stopping=!!pending&&pending===runId||cancelling;
 const action=stopping?'stop':composerAction(running,cancelling,hasContent);
 const busy=stopping||sending,label=action==='stop'?(stopping?'正在停止':'停止'):retry?'重试发送':'发送消息';
 async function stop(){
  if(!running||cancelling||latch.current===runId)return;
  latch.current=runId;setPending(runId);
  try{await onStop();}catch{if(latch.current===runId){latch.current='';setPending('');}}
 }
 return <button type={action==='stop'?'button':'submit'} className={'send-button'+(action==='stop'?' stop-button':'')} aria-label={label} title={action==='stop'?'停止当前任务':running?'发送补充内容':label} aria-busy={busy||undefined} data-action={action} disabled={busy||(action==='send'&&!canSend)} onClick={action==='stop'?()=>void stop():undefined}>
  {busy?<LoaderCircle className="spin" size={18}/>:action==='stop'?<Square className="stop-glyph" size={15} fill="currentColor" strokeWidth={0}/>:<ArrowUp size={20}/>}
 </button>;
}
