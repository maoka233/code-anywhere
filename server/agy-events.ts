import type {ChatBlock, ChatMessage, ChatPatch} from '../shared/claude-chat.js';

export type AgyMessagePatch = Extract<ChatPatch, {type:'message'|'block'|'delta'|'done'|'task'|'tool_result'|'identity'}>;
const text = (value: unknown): string => typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);

/** Translates the OFFICIAL agy event/step protocol. No ANSI parsing and no
 * conversion of model history. step_index is stable only within a native ID. */
export class AgyEventProjector {
  private steps = new Map<string, {id:string; type:string; done:boolean}>();
  hasResponse = false;
  /** Native key of the first ROOT user input of this turn (page message or hidden continuation). */
  inputKey?: string;
  lastRootKey?:string;
  /** @param currentInputId page message that this turn's first root native input belongs to.
   *  @param hiddenInput the first root native input is an app-generated continuation (never a page message). */
  constructor(readonly runId: string, private emit: (patch: AgyMessagePatch) => void, public currentInputId?: string, readonly hiddenInput = false) {}

  consume(step: Record<string, any>, rootId?: string | null): void {
    if (!Number.isSafeInteger(step.step_index) || step.step_index < 0) return;
    const native = String(step.conversation_id || rootId || 'pending');
    const key = native+':'+step.step_index;
    if (step.step_type === 'checkpoint') return;
    if(rootId&&native===rootId)this.lastRootKey=key;
    if (step.step_type === 'user_input') {
      // Only the first root input is this turn's prompt. Child-agent inputs and
      // later injected steer/answer inputs never re-stamp the page message.
      if (step.state === 'DONE' && !this.inputKey && rootId && native === rootId) {
        this.inputKey = key;
        if (!this.hiddenInput && this.currentInputId) this.emit({type:'identity', id:this.currentInputId, nativeId:key});
      }
      return;
    }
    let record = this.steps.get(key);
    if (record?.done) return; // duplicate final snapshots must not append text
    const type = step.step_type === 'agent_response' ? 'text' : step.step_type === 'thinking' ? 'thinking' : 'tool';
    if (!record) {
      const id = this.runId+':'+key;
      record = {id, type, done:false}; this.steps.set(key,record);
      const block: ChatBlock = type === 'tool'
        ? {type:'tool', id, name:step.tool_name || step.tool_info?.name || (step.subagent_info ? 'invoke_subagent' : step.step_type || '工具')}
        : {type, text:''};
      const message: ChatMessage = {id, runId:this.runId, at:Date.now(), role:'assistant', live:true, blocks:[block],
        agyTurn:{stepKey:key,inputKey:this.inputKey,continuation:this.hiddenInput},...(rootId && native !== rootId ? {parent:native} : {})};
      this.emit({type:'message',message});
    }
    if (type === 'text' || type === 'thinking') {
      if (typeof step.text_delta === 'string' && step.text_delta) {
        this.emit({type:'delta', id:record.id, index:0, kind:type, text:step.text_delta});
        if (type === 'text' && (!rootId || native === rootId)) this.hasResponse = true;
      }
    } else {
      const info = step.tool_info || {};
      const block: ChatBlock = {type:'tool', id:record.id, name:step.tool_name || info.name || (step.subagent_info ? 'invoke_subagent' : step.step_type || '工具'),
        input:info.parameters && typeof info.parameters === 'object' ? info.parameters : {}};
      if (Object.hasOwn(info,'output')) block.output = text(info.output);
      if (info.error) {block.error = true; block.output = [block.output, text(info.error.message || info.error)].filter(Boolean).join('\n');}
      if (step.state === 'DONE' && block.output === undefined) block.output = step.subagent_info ? text(step.subagent_info) : '';
      this.emit({type:'block', id:record.id, index:0, block});
      for (const child of step.subagent_info?.subagents || []) {
        if (!child.conversation_id) continue;
        this.emit({type:'task',task:{id:String(child.conversation_id),toolId:record.id,
          description:String(child.role || child.type_name || '子代理'),state:'observed',
          summary:'原生子代理已登记；此事件不证明后台任务已完成'}});
      }
    }
    if (step.state === 'DONE') {
      record.done = true;
      this.emit({type:'done',id:record.id,finishedAt:Date.now(),timeSource:'observed',endState:'completed'});
    }
  }

  result(result: Record<string, any>): void {
    // A result contains the whole turn answer. Never append it after deltas.
    if (!this.hasResponse && typeof result.response === 'string' && result.response) {
      this.hasResponse = true;
      this.emit({type:'message',message:{id:'result:'+this.runId+(this.inputKey?':'+this.inputKey:''),runId:this.runId,at:Date.now(),role:'assistant',
        live:false,finishedAt:Date.now(),timeSource:'observed',endState:result.status === 'SUCCESS' ? 'completed' : 'interrupted',
        agyTurn:{inputKey:this.inputKey,continuation:this.hiddenInput},blocks:[{type:'text',text:result.response}]}});
    }
  }
}
