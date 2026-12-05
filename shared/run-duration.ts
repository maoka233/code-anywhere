/** Common Pi/Claude wall elapsed time. Never infer task duration from message
 * timestamps or let a terminal task without an end receipt keep counting. */
export interface TimedRun {id?:string;state:string;started_at:number|null;ended_at:number|null;}
const terminal=new Set(['completed','failed','cancelled','interrupted','timed_out']);
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0&&n<=8640000000000000;
export function runElapsedSeconds(run:TimedRun|null|undefined,now=Date.now()):number|null{
 if(!run||!valid(run.started_at))return null;
 const end=valid(run.ended_at)?run.ended_at:terminal.has(run.state)?null:valid(now)?now:null;
 if(end===null||end<run.started_at)return null;
 return Math.floor((end-run.started_at)/1000);
}
export function formatElapsedSeconds(seconds:number):string{
 const n=Math.max(0,Math.floor(seconds));return n>=60?`${Math.floor(n/60)} 分 ${n%60} 秒`:`${n} 秒`;
}
export function runDuration(run:TimedRun|null|undefined,now=Date.now()):string{
 const seconds=runElapsedSeconds(run,now);return seconds===null?'耗时未记录':formatElapsedSeconds(seconds);
}
export const finishedRunLabels:Record<string,string>={completed:'已完成',failed:'执行失败',cancelled:'已停止',interrupted:'执行中断',timed_out:'执行超时'};
export function runTimingDetail(run:TimedRun):string{
 const start=valid(run.started_at)?new Date(run.started_at).toLocaleString():'未记录';
 const end=valid(run.ended_at)?new Date(run.ended_at).toLocaleString():'未记录';
 return `开始：${start}；结束：${end}。耗时按服务端记录的整轮起止计算，包含模型等待、工具执行和等待确认，不是单条回复耗时。`;
}
