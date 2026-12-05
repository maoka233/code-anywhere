import type {ChatTask} from '../shared/claude-chat.js';
const terminal=new Set(['completed','failed','stopped','cancelled','interrupted']);
const state=(s:string)=>s==='killed'?'stopped':s;
/** A background level is scoped to one CLI process, not one user turn.
 * Edge events supply details; they cannot resurrect IDs absent from the latest
 * level. Absence proves not-running, never successful completion. */
export class ClaudeBackgroundState {
 private live?:Set<string>;private rows=new Map<string,ChatTask>();
 constructor(initial:ChatTask[],private emit:(task:ChatTask)=>void){for(const t of initial)this.rows.set(t.id,{...t});}
 reset(){this.live=undefined;for(const t of this.rows.values())if(t.state==='running')this.set({...t,state:'interrupted',nativeState:'interrupted',summary:'原生进程已更换，旧后台任务未续接；执行结果需核对'});}
 private set(row:ChatTask){this.rows.set(row.id,row);this.emit(row);}
 consume(raw:any):boolean {
  if(raw.type!=='system')return false;
  if(raw.subtype==='background_tasks_changed'){
   if(!Array.isArray(raw.tasks)||raw.tasks.some((t:any)=>!t||typeof t.task_id!=='string'||!t.task_id))return true;
   this.live=new Set(raw.tasks.map((t:any)=>t.task_id));
   for(const old of [...this.rows.values()])if(old.state==='running'&&!this.live.has(old.id))this.set({...old,state:terminal.has(old.nativeState||'')?old.nativeState!:'ended',summary:old.summary||'原生已不再运行此后台任务；完成结果以记录为准'});
   for(const t of raw.tasks){const old=this.rows.get(t.task_id);this.set({...old,id:t.task_id,state:'running',description:String(t.description||old?.description||'后台任务').slice(0,300),taskType:t.task_type||old?.taskType});}return true;
  }
  if(!['task_started','task_progress','task_notification','task_updated'].includes(raw.subtype))return false;
  if(typeof raw.task_id!=='string'||!raw.task_id)return true;
  const old=this.rows.get(raw.task_id),patch=raw.patch||{},reported=state(raw.status||patch.status||'running');
  const nativeState=terminal.has(old?.nativeState||'')&&!terminal.has(reported)?old!.nativeState!:reported;
  const effective=this.live?(this.live.has(raw.task_id)?'running':terminal.has(nativeState)?nativeState:'ended'):nativeState;
  this.set({...old,id:raw.task_id,toolId:raw.tool_use_id||old?.toolId,taskType:raw.task_type||old?.taskType,description:String(raw.description||patch.description||old?.description||raw.summary||'后台任务').slice(0,300),state:effective,nativeState,summary:String(raw.summary||patch.error||old?.summary||'').slice(0,4000)});return true;
 }
 ended(reason:string){this.live=new Set();for(const t of this.rows.values())if(t.state==='running')this.set({...t,state:'interrupted',nativeState:'interrupted',summary:reason});}
}

export const CLAUDE_BACKGROUND_BASH_MS=10*60*1000;
/** Finite background phase budget only for ordinary Bash calls. An explicit
 * run_in_background:true with no timeout is intentional persistent work; never
 * infer persistence from command text or auto-expire subagents/permissions. */
export function claudeBashBudget(input:any):number|undefined {
 if(input?.timeout!==undefined)return typeof input.timeout==='number'&&Number.isFinite(input.timeout)&&input.timeout>0?input.timeout:undefined;
 return input?.run_in_background===true?undefined:CLAUDE_BACKGROUND_BASH_MS;
}
export class ClaudeBashWatch {
 private tools=new Map<string,number|undefined>();private tasks=new Map<string,{deadline:number;requested:boolean}>();private closing=false;private live?:Set<string>;
 constructor(private stop:(id:string)=>Promise<void>,private notice:(text:string)=>void,private now=()=>Date.now()){}
 pre(input:any){if(input?.tool_name!=='Bash'||typeof input.tool_use_id!=='string')return {};const b=input.tool_input;
  this.tools.set(input.tool_use_id,claudeBashBudget(b));if(this.tools.size>1000)this.tools.delete(this.tools.keys().next().value!);
  return b&&typeof b==='object'&&b.timeout===undefined&&b.run_in_background!==true?{hookSpecificOutput:{hookEventName:'PreToolUse' as const,updatedInput:{...b,timeout:CLAUDE_BACKGROUND_BASH_MS}}}:{};
 }
 observe(raw:any){if(raw.type!=='system')return;
  if(raw.subtype==='background_tasks_changed'&&Array.isArray(raw.tasks)){const ids=new Set<string>(raw.tasks.map((t:any)=>t.task_id));this.live=ids;for(const id of this.tasks.keys())if(!ids.has(id))this.tasks.delete(id);}
  if(raw.subtype==='task_notification'||raw.subtype==='task_updated'&&terminal.has(state(raw.patch?.status)))this.tasks.delete(raw.task_id);
  if(raw.subtype==='task_started'&&typeof raw.task_id==='string'&&!this.tasks.has(raw.task_id)&&(!this.live||this.live.has(raw.task_id))){
   const budget=this.tools.get(raw.tool_use_id);if(budget!==undefined)this.tasks.set(raw.task_id,{deadline:this.now()+budget,requested:false});
  }
 }
 async tick(){if(this.closing)return;for(const [id,t]of this.tasks)if(!t.requested&&this.now()>=t.deadline){t.requested=true;this.notice('临时 Bash 后台任务超过其后台时间预算，正在请求原生停止；已有操作保留，不会重做。');try{await this.stop(id);}catch{this.notice('后台任务的停止回执尚未确认，请在任务面板核对；未把它标记为完成。');}}}
 close(){this.closing=true;this.tools.clear();this.tasks.clear();}
}
