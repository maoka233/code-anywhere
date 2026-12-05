import {readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import type {Store} from './store.js';
import {nativeEntries,activeBranch,type HistoryEntry} from './native-history.js';

export interface MessageVersion {id:string;session_id:string;group_id:string;entry_id:string|null;leaf_id:string;role:string;kind:string;run_id:string|null;created_at:number}
export interface VersionControl {groupId:string;currentId:string;index:number;total:number;choices:{id:string;kind:string}[]}
export function versionRows(store:Store,id:string){return store.all<MessageVersion>('SELECT * FROM message_versions WHERE session_id=? ORDER BY created_at,rowid',id);}
/** Only use the official SessionManager after the owning RPC process has stopped.
 * branch + appendCustomEntry persists a new leaf in the SAME append-only JSONL.
 * A metadata marker carries no user instruction and never invokes an agent. */
export function moveNativeLeaf(path:string,anchor:string|null,operationId:string){
 const before=readFileSync(path),sm=SessionManager.open(path,dirname(path));
 if(anchor!==null&&!sm.getEntry(anchor))throw Error('原生版本位置不存在，未移动历史');
 if(anchor===null)sm.resetLeaf();else sm.branch(anchor);
 const leaf=sm.appendCustomEntry('pa_history_cursor',{version:1,operationId});
 const after=readFileSync(path);
 if(after.length<=before.length||!after.subarray(0,before.length).equals(before)||nativeEntries(path).at(-1)?.id!==leaf)throw Error('Pi 未确认追加式历史位置，未继续派发');
 return leaf;
}
/** Any pending assistant tool calls would make an answer-only context invalid.
 * Do not invent results or run those calls again to repair it. */
export function assertCompleteToolPairs(entries:HistoryEntry[],leaf:string|null){
 const pending=new Set<string>();
 for(const e of activeBranch(entries,leaf)){
  if(e.type!=='message')continue;
  if(e.message?.role==='assistant')for(const b of Array.isArray(e.message.content)?e.message.content:[])if(b.type==='toolCall')pending.add(b.id);
  if(e.message?.role==='toolResult')pending.delete(e.message.toolCallId);
 }
 if(pending.size)throw Error('此位置有未完成的工具调用，请选择本轮最终回复；不会为了重答而重放工具。');
}
/** Save the latest continuation of every visible choice, not only the last
 * revision. Returning to an older message version restores its own full tail. */
export function syncVersionHeads(store:Store,id:string,path:string){
 const entries=nativeEntries(path),leaf=entries.at(-1)?.id;if(!leaf)return;
 const branch=activeBranch(entries),ids=new Set(branch.map(e=>e.id));
 for(const v of versionRows(store,id)){
  let entry=v.entry_id;
  if(!entry&&ids.has(v.leaf_id)){
   const after=branch.slice(branch.findIndex(e=>e.id===v.leaf_id)+1);
   const matches=after.filter(e=>e.type==='message'&&e.message?.role===v.role);
   entry=(v.role==='user'?matches[0]?.id:matches.filter(e=>!(Array.isArray(e.message.content)&&e.message.content.some((b:any)=>b.type==='toolCall'))).at(-1)?.id)||null;
   if(entry)store.exec('UPDATE message_versions SET entry_id=? WHERE id=?',entry,v.id);
  }
  if(entry&&ids.has(entry))store.exec('UPDATE message_versions SET leaf_id=? WHERE id=?',leaf,v.id);
 }
}
export function versionControls(store:Store,id:string,path:string){
 const entries=nativeEntries(path),branch=activeBranch(entries),visible=new Set(branch.filter(e=>e.type==='message').map(e=>e.id));
 const rows=versionRows(store,id),groups=new Map<string,MessageVersion[]>(),controls:Record<string,VersionControl>={};let fallback:VersionControl|undefined;
 for(const v of rows){const group=groups.get(v.group_id)||[];group.push(v);groups.set(v.group_id,group);}
 for(const [groupId,choices] of groups){
  if(choices.length<2)continue;
  let current=choices.find(v=>v.entry_id&&visible.has(v.entry_id));
  // A generation that failed/cancelled before producing a message still has a
  // persisted cursor. Its original request offers an escape back to the old version.
  if(!current)current=choices.find(v=>!v.entry_id&&branch.some(e=>e.id===v.leaf_id));
  if(!current)continue;
  const entry=current.entry_id||[...branch].reverse().find(e=>e.type==='message'&&e.message?.role==='user')?.id;
  const control={groupId,currentId:current.id,index:choices.indexOf(current)+1,total:choices.length,choices:choices.map(v=>({id:v.id,kind:v.kind}))};
  if(entry)controls[entry]=control;else fallback=control;
 }
 return {leafId:entries.at(-1)?.id||null,controls,fallback};
}

export function recordVersionRun(store:Store,id:string,path:string,runId:string){
 syncVersionHeads(store,id,path);const leaf=nativeEntries(path).at(-1)?.id;
 if(leaf)store.exec('INSERT INTO run_history_heads VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET leaf_id=excluded.leaf_id',runId,leaf);
}
export function runBelongsToView(store:Store,path:string,runId:string){
 const head=store.one<{leaf_id:string}>('SELECT leaf_id FROM run_history_heads WHERE run_id=?',runId);
 return !head||activeBranch(nativeEntries(path)).some(e=>e.id===head.leaf_id);
}
