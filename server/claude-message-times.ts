import type {Store} from './store.js';
import type {ChatMessage,ChatRun} from '../shared/claude-chat.js';
import {validTime,type MessageEndState} from '../shared/claude-message-time.js';
/** One-way metadata repair from saved evidence only. Never invokes an agent or
 * rewrites native transcripts. Migration/order timestamps are not completion. */
export function backfillClaudeMessageTimes(store:Store):number{
 const all=store.all<{data:string}>('SELECT data FROM claude_chat_messages').map(row=>JSON.parse(row.data) as ChatMessage);
 const pending=new Map<string,ChatMessage>(),repaired=new Map<string,ChatMessage>(),lastByRun=new Map<string,ChatMessage>();
 for(const message of all){
  let m=message;
  if(m.id.startsWith('retired:')&&m.timestampKnown===undefined){m={...m,timestampKnown:false};repaired.set(m.id,m);}
  if(m.role!=='assistant')continue;
  // Determine the actual last response, not merely the last response missing
  // a timestamp; otherwise a turn end could be assigned to an earlier message.
  if(m.runId&&(!lastByRun.has(m.runId)||lastByRun.get(m.runId)!.at<=m.at))lastByRun.set(m.runId,m);
  if(!validTime(m.finishedAt))pending.set(m.id,m);
 }
 let cursor=0;
 while(pending.size){
  const rows=store.all<{seq:number;data:string;created_at:number}>("SELECT seq,data,created_at FROM events WHERE type='claude_chat' AND seq>? ORDER BY seq LIMIT 128",cursor);
  if(!rows.length)break;
  for(const row of rows){cursor=row.seq;let payload:any;try{payload=JSON.parse(row.data);}catch{continue;}
   for(const p of payload.patches||[]){
    const id=p.type==='done'?p.id:p.type==='message'&&p.message?.role==='assistant'&&!p.message?.live?p.message.id:null;
    const m=pending.get(id);if(!m||validTime(repaired.get(id)?.finishedAt)||!validTime(row.created_at)||m.timestampKnown===false)continue;
    const event=p.type==='message'?p.message:p;
    const endState:MessageEndState=['completed','stopped','interrupted'].includes(event.endState)?event.endState:'completed';
    repaired.set(id,{...m,live:false,finishedAt:validTime(event.finishedAt)||row.created_at,timeSource:'recorded-event',endState});
   }
  }
 }
 for(const [runId,last] of lastByRun){
  const run=store.one<ChatRun>('SELECT * FROM claude_chat_runs WHERE id=?',runId);
  if(!run?.ended_at||!validTime(run.ended_at)||!['completed','failed','cancelled','interrupted'].includes(run.state))continue;
  for(const m of all)if(m.runId===runId&&m.live&&!validTime(repaired.get(m.id)?.finishedAt))repaired.set(m.id,{...(repaired.get(m.id)||m),live:false});
  const m=pending.get(last.id);
  if(!m||m.timestampKnown===false||validTime(repaired.get(m.id)?.finishedAt))continue;
  repaired.set(m.id,{...m,live:false,finishedAt:run.ended_at,timeSource:'run',endState:run.state==='completed'?'completed':run.state==='cancelled'?'stopped':'interrupted'});
 }
 store.transaction(()=>{for(const m of repaired.values())store.exec('UPDATE claude_chat_messages SET data=? WHERE id=?',JSON.stringify(m),m.id);});
 return repaired.size;
}
