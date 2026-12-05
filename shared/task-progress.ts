import type {TaskActivity} from './types.js';
export function quietProgress(activity:TaskActivity|undefined,now:number,waiting=false){
  if(!activity||waiting||activity.phase==='waiting'||activity.phase==='finishing')return {quiet:false,label:'',detail:''};
  if(activity.notice?.kind==='repetitive_output')return {quiet:true,label:'疑似重复输出 · 尚无新的工具进展',detail:'已收到上游响应，但近期正文高度重复。这是提示，不代表确认故障；可停止后切换模型继续，已有操作不会回滚，也不会自动重跑。'};
  const seconds=Math.max(0,Math.floor((now-activity.lastProgressAt)/1000));
  const quiet=seconds>=120;
  const age=seconds>=60?`${Math.floor(seconds/60)} 分钟`:`${seconds} 秒`;
  const phase=activity.phase==='tool'?activity.toolName||'工具':activity.phase==='compaction'?'历史整理':'模型响应';
  const budget=activity.deadlineAt?Math.max(0,Math.ceil((activity.deadlineAt-now)/1000)):undefined;
  const remaining=budget===undefined?'':budget>0?`；本次命令剩余约 ${Math.ceil(budget/60)} 分钟`:'；命令期限已到，正在确认结束状态';
  return {quiet,label:quiet?`${phase} · ${age}无新进展`:'',detail:`最近一次实际进展：${age}前${remaining}。连接在线和计时增长不表示任务有新进展；长命令暂时无输出也不等于卡死。`};
}
