import React,{memo} from 'react';
import {CheckCheck,Square,AlertCircle} from 'lucide-react';
import {finishedRunLabels,runDuration,runElapsedSeconds,runTimingDetail,type TimedRun} from '../shared/run-duration.js';
/** Both engines use the same compact result row and stylesheet. One row per
 * selected task, never a repeated duration on every intermediate message. */
export const RunFinish=memo(function RunFinish({run,onRecords,background=0}:{run:TimedRun;onRecords:()=>void;background?:number}){
 if(!finishedRunLabels[run.state])return null;
 const label=run.state==='completed'&&background>0?'前台已完成':finishedRunLabels[run.state];
 return <div className="run-finish" data-run-id={run.id} aria-label="任务结果与耗时" title={runTimingDetail(run)}>
  {run.state==='completed'?<CheckCheck size={15}/>:run.state==='cancelled'?<Square size={13}/>:<AlertCircle size={15}/>}
  <span>{label} · <span aria-label="本轮总耗时" data-duration-seconds={runElapsedSeconds(run)??undefined}>{runDuration(run)}</span></span>
  <button type="button" onClick={onRecords}>查看记录</button>
 </div>;
});
