import {RepeatedOutput} from './repeated-output.js';
import {createHash} from 'node:crypto';
import type {TaskActivity,NativeMessage,ProviderRequest} from '../shared/types.js';
import type {ExecutionPolicy} from '../shared/model-settings.js';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)??'').digest('hex');
const finiteSeconds=(n:any)=>typeof n==='number'&&Number.isFinite(n)&&n>0&&n*1000<=2147483647?n:undefined;
/** Progress means native work, never an HTTP heartbeat, elapsed timer, or get_state reply.
 * No task text or command output is retained here. Each active tool has its own deadline. */
export class TaskWatch {
  lastProgressAt:number;phaseStartedAt:number;phase:TaskActivity['phase']='starting';
  revision=0;lastProbeAt=0;idleChecks=0;probeFailures=0;checking=false;lastPublishedAt=0;
  tools=new Map<string,{name:string;startedAt:number;deadlineAt?:number;outputHash?:string}>();
  private pendingDeadlines=new Map<string,number>();private messageHash='';
  private repetition:RepeatedOutput;private providerRequest?:ProviderRequest;
  constructor(public startedAt:number){this.repetition=new RepeatedOutput(startedAt);this.lastProgressAt=startedAt;this.phaseStartedAt=startedAt;}
  progress(at:number){this.lastProgressAt=at;this.revision++;this.idleChecks=0;this.probeFailures=0;}
  setPhase(phase:TaskActivity['phase'],at:number){if(phase!==this.phase){this.phase=phase;this.phaseStartedAt=at;}}
  observe(e:any,at=Date.now()):boolean {
    const before=this.revision;
    switch(e.type){
      case 'pa_provider_request': this.providerRequest={state:e.state,provider:e.provider,model:e.model,api:e.api,at:e.at,...(e.status?{status:e.status}:{})};break;
      case 'pa_tool_deadline': {
        const seconds=finiteSeconds(e.timeoutSeconds);if(seconds===undefined||typeof e.toolCallId!=='string')break;
        const t=this.tools.get(e.toolCallId);if(t)t.deadlineAt=t.startedAt+seconds*1000;
        else if(this.pendingDeadlines.size<128)this.pendingDeadlines.set(e.toolCallId,seconds);
        break;
      }
      case 'tool_execution_start': {
        this.repetition.reset(at);
        const seconds=this.pendingDeadlines.get(e.toolCallId)??finiteSeconds(e.args?.timeout);
        this.pendingDeadlines.delete(e.toolCallId);
        this.tools.set(e.toolCallId,{name:String(e.toolName||'tool').slice(0,80),startedAt:at,...(seconds===undefined?{}:{deadlineAt:at+seconds*1000})});
        this.setPhase('tool',at);this.progress(at);break;
      }
      case 'tool_execution_update': {
        const t=this.tools.get(e.toolCallId),content=e.partialResult?.content;
        const meaningful=Array.isArray(content)&&content.some((b:any)=>b.type==='text'&&b.text?.length);
        if(t&&meaningful){const hash=digest(content);if(hash!==t.outputHash){t.outputHash=hash;this.progress(at);}}break;
      }
      case 'tool_execution_end': this.tools.delete(e.toolCallId);this.pendingDeadlines.delete(e.toolCallId);this.setPhase(this.tools.size?'tool':'model',at);this.progress(at);break;
      case 'message_update': {
        const d=e.assistantMessageEvent;
        if(d?.type==='text_delta'&&typeof d.delta==='string'&&!this.tools.size)this.repetition.push(d.delta,at);
        if(typeof d?.delta==='string'&&d.delta.length){this.progress(at);break;}
        const partial=e.message??d?.partial??d?.message;
        if(partial){const hash=digest(partial.content);if(hash!==this.messageHash){this.messageHash=hash;this.progress(at);}}break;
      }
      case 'message_start': if(e.message?.role==='assistant')this.repetition.reset(at);this.progress(at);break;
      case 'message_end':
        this.repetition.reset(at);
        if(e.message?.role==='toolResult'){this.tools.delete(e.message.toolCallId);this.pendingDeadlines.delete(e.message.toolCallId);this.setPhase(this.tools.size?'tool':'model',at);}
        this.progress(at);break;
      case 'agent_start': case 'turn_start': case 'compaction_end': case 'auto_retry_end': this.setPhase(this.tools.size?'tool':'model',at);this.progress(at);break;
      case 'compaction_start': this.setPhase('compaction',at);this.progress(at);break;
      case 'pa_compaction_progress': case 'summarization_retry_scheduled': this.progress(at);break;
      case 'auto_retry_start': this.setPhase('retry',at);this.progress(at);break;
      case 'agent_settled': this.setPhase('finishing',at);this.progress(at);break;
      case 'agent_end': this.progress(at);break;
      case 'extension_ui_request': if(['select','confirm','input','editor'].includes(e.method)){this.setPhase('waiting',at);this.progress(at);}break;
    }
    return before!==this.revision;
  }
  summary():TaskActivity {
    const tool=[...this.tools.values()].sort((a,b)=>a.startedAt-b.startedAt)[0];
    return {...(this.providerRequest?{providerRequest:this.providerRequest}:{}),...(this.repetition.since!==undefined?{notice:{kind:'repetitive_output' as const,since:this.repetition.since}}:{}),phase:this.phase,lastProgressAt:this.lastProgressAt,phaseStartedAt:this.phaseStartedAt,...(tool?{toolName:tool.name,deadlineAt:tool.deadlineAt}:{}),checkedAt:this.lastProbeAt||undefined};
  }
  /** No global task-age limit: an hour-long task with real progress remains active.
   * Quiet tools with an explicit long deadline and human confirmations are protected. */
  timeoutReason(now:number,policy:ExecutionPolicy):string|undefined {
    if(this.phase==='waiting'||this.phase==='compaction'||this.phase==='finishing')return;
    if(this.tools.size){
      const overdue=[...this.tools.values()].find(t=>t.deadlineAt!==undefined&&now>t.deadlineAt+30000);
      return overdue?`${overdue.name} 已超过本次命令期限，且 30 秒内未收到结束回执；已停止等待，未重新执行。`:undefined;
    }
    const budget=Math.max(policy.requestTimeoutMs,policy.idleTimeoutMs)*(policy.maxRetries+1)+60000;
    if(now-this.lastProgressAt>budget)return '模型阶段超过请求与重试等待预算，仍无新进展；已停止等待，未重新执行。';
  }
}
/** A native idle response alone is not success. Require a current-turn terminal
 * assistant message and complete tool pairs on the actual persisted path. */
export function terminalEvidence(messages:NativeMessage[],startedAt:number):boolean {
  const pending=new Set<string>();
  for(const m of messages){
    if(m.role==='assistant')for(const b of Array.isArray(m.content)?m.content:[])if(b.type==='toolCall')pending.add(b.id);
    if(m.role==='toolResult')pending.delete(m.toolCallId||'');
  }
  const last=messages.at(-1);
  return pending.size===0&&last?.role==='assistant'&&Number(last.timestamp)>=startedAt&&['stop','error','aborted'].includes(last.stopReason||'');
}
