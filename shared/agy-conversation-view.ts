import type {ChatMessage} from './claude-chat.js';
import type {ClaudeConversationRow} from './claude-conversation-view.js';
const nativeKey=(key?:string)=>{const m=key?.match(/^([a-f0-9-]{36}):(\d+)$/i);return m?{native:m[1],index:Number(m[2]),key:key!}:undefined;};
/** Answers belong to native inputs/attempts, not just the app run. A later
 * continuation or system message must not fold a prior answer into tool logs.
 * Legacy association uses saved native IDs only, never "done" text heuristics. */
export function agyConversationRows(messages:ChatMessage[],hiddenInputs:string[]=[]):ClaudeConversationRow[]{
 const rows:ClaudeConversationRow[]=[],hidden=new Set(hiddenInputs),boundaries=[...hiddenInputs,...messages.filter(m=>m.role==='user'&&!m.parent&&!m.undelivered).map(m=>m.nativeId||'')].map(nativeKey).filter((v):v is NonNullable<typeof v>=>!!v);
 const turn=(m:ChatMessage)=>{if(m.agyTurn?.inputKey)return {key:m.agyTurn.inputKey,continuation:m.agyTurn.continuation};const prefix=m.runId+':',key=nativeKey(m.agyTurn?.stepKey||(m.id.startsWith(prefix)?m.id.slice(prefix.length):undefined));if(key){const prior=boundaries.filter(b=>b.native===key.native&&b.index<=key.index).sort((a,b)=>b.index-a.index)[0];if(prior)return {key:prior.key,continuation:hidden.has(prior.key)};}return {key:m.agyTurn?.continuation?'internal:'+m.runId:undefined,continuation:m.agyTurn?.continuation||false};};
 let segment:ChatMessage[]=[],scope:string|undefined,continuation=false;
 const flush=()=>{
  if(!segment.length)return;
  const hasTools=segment.some(m=>m.blocks.some(b=>b?.type==='tool'));
  const lastText=segment.findLast(m=>!m.parent&&m.blocks.some(b=>(b?.type==='text'&&!!b.text)||b?.type==='image')&&!m.blocks.some(b=>b?.type==='tool'));
  let group:Extract<ClaudeConversationRow,{kind:'activity'}>|undefined;
  for(const m of segment){
   const explicitError=m.blocks.some(b=>b?.type==='text'&&/^API Error:|^Error:/.test(b.text||''));
   if(!hasTools||m===lastText||explicitError){const message=continuation&&!m.parent?{...m,agyTurn:{...m.agyTurn,inputKey:scope,continuation:true}}:m;rows.push({kind:'message',key:m.id,message});}
   else{if(!group){group={kind:'activity',key:'activity:'+m.runId+':'+m.id,messages:[]};rows.push(group);}group.messages.push(m);}
  }segment=[];
 };
 for(const m of messages){if(m.role!=='assistant'){flush();scope=undefined;continuation=false;rows.push({kind:'message',key:m.id,message:m});continue;}const t=turn(m);if(segment.length&&(segment[0].runId!==m.runId||t.key&&scope&&t.key!==scope)){flush();scope=undefined;continuation=false;}if(!scope&&t.key){scope=t.key;continuation=t.continuation;}segment.push(m);}flush();return rows;
}
