import type {ChatRun} from './claude-chat.js';
/** Startup progress is opt-in so existing Claude labels remain unchanged. */
export function nativeRunPhase(run:Pick<ChatRun,'state'|'phase'>|null|undefined,showStartupPhase=false):string {
 if(run?.state==='waiting')return '等待确认';
 if(run?.state==='starting')return showStartupPhase&&run.phase?run.phase:'正在准备';
 if(run?.state==='stopping')return '正在停止';
 return run?.phase||'正在执行';
}
