import type {ChatMessage} from './claude-chat.js';
export type ClaudeConversationRow={kind:'message';key:string;message:ChatMessage}|{kind:'activity';key:string;messages:ChatMessage[]};
/** Group a run's reasoning, commentary and all subagent/tool events together.
 * The final root answer, user turns and error notices stay outside. This changes
 * presentation only; original messages and their ordering are never mutated. */
export function claudeConversationRows(messages:ChatMessage[]):ClaudeConversationRow[]{
 const rows:ClaudeConversationRow[]=[];let segment:ChatMessage[]=[];
 const flush=()=>{
  if(!segment.length)return;
  const hasTools=segment.some(m=>m.blocks.some(b=>b?.type==='tool'));
  if(!hasTools){for(const message of segment)rows.push({kind:'message',key:message.id,message});segment=[];return;}
  const lastRoot=segment.findLast(m=>!m.parent),finalId=lastRoot?.blocks.some(b=>b?.type==='text'||b?.type==='image')&&!lastRoot.blocks.some(b=>b?.type==='tool')?lastRoot.id:null;
  let group:Extract<ClaudeConversationRow,{kind:'activity'}>|undefined;
  for(const m of segment){
   const error=m.blocks.some(b=>b?.type==='text'&&/^API Error:|^Error:/.test(b.text||''));
   if(m.id===finalId||error){rows.push({kind:'message',key:m.id,message:m});continue;}
   if(!group){group={kind:'activity',key:'activity:'+m.runId+':'+m.id,messages:[]};rows.push(group);}group.messages.push(m);
  }
  segment=[];
 };
 for(const m of messages){
  if(m.role!=='assistant'){flush();rows.push({kind:'message',key:m.id,message:m});continue;}
  if(segment.length&&segment[0].runId!==m.runId)flush();segment.push(m);
 }flush();return rows;
}
