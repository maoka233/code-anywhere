/** Native Pi extension: answer an existing turn again without executing tools.
 * The host has selected the exact native parent of the old answer while idle.
 * All completed tool messages remain in that branch; no transcript is replayed.
 * This mode is process-local and the host closes this worker when the run ends. */
export const ANSWER_ONLY_INSTRUCTION='请仅根据当前会话中已经存在的用户请求、工具回执和执行结果，重新组织并给出最终回答。不要重新执行任务，不要调用任何工具，不要猜测新的外部状态。已失败、未验证或结果未知的操作必须如实保留；缺少依据时明确说明。这里的“重新回答”不会撤销或重新执行任何既有操作。';
export default function answerOnlyExtension(pi){
 let answerOnly=false;
 pi.on('before_agent_start',event=>{
  if(!answerOnly)return;
  pi.setActiveTools([]);
  return {systemPrompt:event.systemPrompt+'\n\n'+ANSWER_ONLY_INSTRUCTION};
 });
 pi.on('tool_call',()=>answerOnly?{block:true,reason:'本轮为仅重新回答，工具执行已禁用。请依据已有回执作答。'}:undefined);
 pi.registerCommand('pa-answer-only',{
  description:'Pi Anywhere 内部：只根据现有上下文重新回答，不执行工具',
  handler:async(_args,ctx)=>{
   if(!ctx.isIdle())throw Error('Wait for the current Pi task to finish');
   answerOnly=true;pi.setActiveTools([]);
   pi.sendMessage({customType:'pa_answer_only',content:ANSWER_ONLY_INSTRUCTION,display:false},{triggerTurn:true});
  }
 });
}
