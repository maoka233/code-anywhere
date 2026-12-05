import type {NativeMessage} from './types.js';
import {messageContent,textPhase} from './message-content.js';
export interface DisplayMessage {message:NativeMessage;key:string;live:boolean}
export type ConversationRow={kind:'message';key:string;item:DisplayMessage}|{kind:'activity';key:string;items:DisplayMessage[]};
export function toolCalls(message:NativeMessage):any[]{return (Array.isArray(message.content)?message.content:[]).filter((b:any)=>b?.type==='toolCall');}
export function imageCount(message:NativeMessage):number{return (Array.isArray(message.content)?message.content:[]).filter((b:any)=>b?.type==='image').length;}
/** Only the view is grouped. Never change model history or infer private
 * reasoning from prose. Explicit final answers and failures remain visible. */
export function conversationRows(messages:NativeMessage[],current:NativeMessage|null=null,offset=0):ConversationRow[]{
 const rows:ConversationRow[]=[];
 const add=(message:NativeMessage,i:number,live:boolean)=>{
  const key=String(message.entryId||`${offset+i}:${message.role}:${message.timestamp??''}`),item={message,key,live};
  const content=messageContent(message),last=rows.at(-1);
  const final=Array.isArray(message.content)&&message.content.some((b:any)=>textPhase(b)==='final_answer');
  const isDetail=message.role==='toolResult'||(message.role==='assistant'&&!final&&!message.errorMessage&&message.stopReason!=='aborted'&&(toolCalls(message).length>0||last?.kind==='activity'&&!content.text&&!imageCount(message)));
  if(isDetail){if(last?.kind==='activity')last.items.push(item);else rows.push({kind:'activity',key:'activity:'+key,items:[item]});}
  else if(message.role==='user'||message.role==='assistant')rows.push({kind:'message',key,item});
 };
 messages.forEach((m,i)=>add(m,i,false));if(current)add(current,messages.length,true);
 return rows;
}
