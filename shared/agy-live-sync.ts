import type {AgySnapshot} from './agy.js';
/** Persisted observation only. Reading this never resumes or resends a native turn. */
export interface AgyPulse {
  sessionId:string;cursor:number;revision:number;sessionUpdatedAt:number;
  runId:string|null;runState:string|null;phase:string|null;lastActivity:number|null;
}
/** Compare with the rendered snapshot, not the global SSE transport cursor:
 * unrelated account events can advance that cursor while this chat is stale. */
export function agyNeedsReconcile(pulse:AgyPulse,view:AgySnapshot|null):boolean {
  if(!view)return true;
  if(pulse.sessionId!==view.session.id)return false;
  return pulse.cursor>view.cursor||pulse.revision!==view.session.revision||
    pulse.sessionUpdatedAt>view.session.updated_at||pulse.runId!==(view.run?.id||null)||
    pulse.runState!==(view.run?.state||null)||pulse.phase!==(view.run?.phase||null)||
    pulse.lastActivity!==(view.run?.last_activity??null);
}
