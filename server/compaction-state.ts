import type {Run,CompactionStatus} from '../shared/types.js';
import {activeStates} from '../shared/types.js';
import {applyEvent,emptyProjection} from '../shared/projection.js';
import type {Store} from './store.js';
/** Rebuild only compact status metadata from this run's durable events.
 * Never copy an LLM summary into the UI or reinterpret old task success. */
export function savedCompaction(store:Store,run:Run|undefined|null):CompactionStatus|undefined {
 if(!run)return;
 // A verified manual recovery is not a new task run. Its newer checkpoint must
 // replace an old compression error in the UI without relabelling task success.
 const manual=store.one<{data:string;created_at:number}>("SELECT data,created_at FROM events WHERE session_id=? AND run_id IS NULL AND type='pi' AND json_extract(data,'$.type')='compaction_end' AND json_extract(data,'$.reason')='manual' AND created_at>=? ORDER BY seq DESC LIMIT 1",run.session_id,run.created_at);
 if(manual){const p=emptyProjection();applyEvent(p,JSON.parse(manual.data),manual.created_at);return p.compaction;}
 const rows=store.all<{data:string;created_at:number}>("SELECT data,created_at FROM events WHERE session_id=? AND run_id=? AND type='pi' AND json_extract(data,'$.type') IN ('compaction_start','compaction_end','summarization_retry_scheduled') ORDER BY seq DESC LIMIT 12",run.session_id,run.id).reverse();
 if(!rows.length)return;
 const p=emptyProjection();for(const row of rows)applyEvent(p,JSON.parse(row.data),row.created_at);
 const value=p.compaction;
 if(value?.state==='running'&&!activeStates.includes(run.state))return {...value,state:run.state==='cancelled'?'cancelled':'failed',endedAt:run.ended_at||Date.now(),retry:undefined,error:run.error||'上次上下文压缩未确认完成，原始会话仍保留。'};
 return value;
}
