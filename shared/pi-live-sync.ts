import type {Snapshot} from './types.js';
/** Persisted observation only; this endpoint never starts or resumes native work. */
export interface PiPulse {
  sessionId:string;cursor:number;sessionUpdatedAt:number;
  latestRunId:string|null;latestRunState:string|null;
}
/** A transport checkpoint includes unrelated sessions. Compare the rendered
 * snapshot instead, and use the latest run rather than a historical branch view. */
export function piNeedsReconcile(pulse:PiPulse,view:Snapshot|null):boolean {
  if(!view)return true;
  if(pulse.sessionId!==view.session.id)return false;
  const latest=view.runs[0];
  return pulse.cursor>view.cursor||pulse.sessionUpdatedAt>view.session.updated_at||
    pulse.latestRunId!==(latest?.id??null)||pulse.latestRunState!==(latest?.state??null);
}
