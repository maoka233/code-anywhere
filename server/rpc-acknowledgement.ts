import type {Config} from './config.js';
import {executionPolicy} from './execution-policy.js';
/** Native preflight may run two sequential summaries, each with native retries.
 * This deadline is only for a pending prompt/compact RPC, not agent task duration.
 * No model calls, retries, or synthetic acceptance are added here. */
export function compactionAcknowledgementMs(config:Config):number {
 const p=executionPolicy(config);
 const requestMs=Math.max(15000,Math.min(900000,p.requestTimeoutMs));
 return Math.min(3600000,Math.max(120000,2*(requestMs+10000)*(Math.max(0,Math.min(3,p.maxRetries))+1)+30000));
}
export interface AckBudget {type:string;baseMs:number;createdAt:number;compactionDeadline?:number}
export function compactionAckDelay(p:AckBudget,event:{type:string},now:number,budgetMs:number):number|undefined {
 if(p.type!=='prompt')return;
 if(event.type==='compaction_start'){
  // A repeated event/retry must not move the absolute upper bound forward.
  p.compactionDeadline??=p.createdAt+budgetMs;
  return Math.max(1,p.compactionDeadline-now);
 }
 if(event.type==='compaction_end')return p.compactionDeadline?Math.max(1,Math.min(p.baseMs,p.compactionDeadline-now)):undefined;
}
