import React,{useEffect,useState} from 'react';
import type {Run,Projection} from '../shared/types.js';
import {quietProgress} from '../shared/task-progress.js';
import {runDuration} from '../shared/run-duration.js';
const states:Record<string,string>={queued:'等待执行',starting:'正在准备',running:'正在执行',retrying:'上游重试',waiting_for_user:'等待确认',cancelling:'正在停止'};
/** The timer belongs to this small status view, not the entire conversation. */
export function ExecutionStatus({run,projection,running,connection,lastSyncedAt,archived,children}:{run:Run|null;projection:Projection|null;running:boolean;connection:string;lastSyncedAt:number;archived:boolean;children?:React.ReactNode}){
 const [now,setNow]=useState(Date.now());
 useEffect(()=>{if(!running||connection!=='online')return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[running,connection,run?.id]);
 const timestamp=connection==='online'?now:lastSyncedAt;
 const elapsed=runDuration(run,timestamp);
 const retry=projection?.retry;
 const progress=quietProgress(projection?.activity,timestamp,run?.state==='waiting_for_user');
 const label=running?(connection!=='online'?'状态待同步':retry?(retry.nextAt>now?`上游重试 ${retry.attempt}/${retry.maxAttempts} · ${Math.ceil((retry.nextAt-now)/1000)} 秒后重试`:`等待重试响应 ${retry.attempt}/${retry.maxAttempts}`):run?.state==='running'?projection?.status:states[run?.state||'']):archived?'已归档 · 恢复后继续':'准备就绪';
 const showQuiet=running&&connection==='online'&&run?.state==='running'&&progress.quiet;
 const response=running&&connection==='online'&&run?.state==='running'&&projection?.activity?.phase==='model'?projection.activity.providerRequest:undefined;
 return <div className={'run-status'+(!running&&!archived?' is-idle':'')} title={running?progress.detail:undefined}><span className={'dot '+(showQuiet||run&&['failed','interrupted','retrying'].includes(run.state)?'amber':'')}/><span aria-label={showQuiet?progress.detail:undefined}>{showQuiet?progress.label:label}</span>{running&&<><span className="subtle" aria-label="本轮总耗时">{elapsed}</span>{response&&!showQuiet&&<span className="subtle provider-receipt" title={`${response.provider} / ${response.model} · ${response.api}${response.status?' · HTTP '+response.status:''}`}>{response.state==='responded'?'上游已响应':'正在请求上游'}</span>}{children}</>}</div>;
}
