import React,{useEffect,useState} from 'react';
import {RotateCw,WifiOff} from 'lucide-react';
import type {ConnectionState} from './live-sync.js';

export interface ConnectionStatusProps {
 state:ConnectionState;
 onRetry:()=>void;
 delayMs?:number;
}

/** Presentation only: a brief interruption stays quiet without claiming online.
 * Keep the slot mounted so connectivity changes never move the conversation. */
export function ConnectionStatus({state,onRetry,delayMs=6000}:ConnectionStatusProps){
 const unavailable=state!=='online';
 const [notice,setNotice]=useState(()=>unavailable&&delayMs<=0);
 useEffect(()=>{
  if(!unavailable){setNotice(false);return;}
  if(delayMs<=0){setNotice(true);return;}
  const timer=setTimeout(()=>setNotice(true),delayMs);
  return()=>clearTimeout(timer);
 },[unavailable,delayMs]);
 // Connecting/offline transitions and manual retries keep the same grace period.
 // The transport alone decides when a fresh connection is actually online.
 const visible=unavailable&&notice;
 const label=state==='offline'?'网络已断开，重新同步':'实时连接恢复中，重新同步';
 const detail=state==='offline'?'设备当前没有网络连接。恢复网络后可点击重新同步。':'实时状态暂未同步，正在自动恢复。点击重新同步。';
 const Icon=state==='offline'?WifiOff:RotateCw;
 return <span className="connection-status" data-state={state} data-visible={visible} aria-hidden={!visible}>
  <button type="button" aria-label={label} title={detail} disabled={!visible} tabIndex={visible?0:-1} onClick={onRetry}><Icon size={16} aria-hidden="true"/></button>
  <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{visible?label:''}</span>
 </span>;
}
