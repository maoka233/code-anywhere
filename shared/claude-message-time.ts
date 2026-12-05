import type {ChatMessage} from './claude-chat.js';
export type MessageEndState='completed'|'stopped'|'interrupted';
export type MessageTimeSource='native'|'observed'|'recorded-event'|'run';
export function validTime(value:unknown):number|undefined {
 const n=typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
 return Number.isFinite(n)&&n>0&&n<=8640000000000000?n:undefined;
}
/** Explicit provenance: a receipt time is not a claimed upstream wall-clock. */
export function messageTime(message:ChatMessage):{at:number;label:string;detail:string}|null{
 if(message.role==='user')return message.timestampKnown===false?null:validTime(message.at)?{at:message.at,label:'发送于',detail:'消息发送时间'}:null;
 if(message.live)return null;
 const end=validTime(message.finishedAt);
 if(end){const label=message.timeSource==='run'?(message.endState==='interrupted'?'中断记录于':message.endState==='stopped'?'本轮停止于':'本轮结束于'):message.endState==='stopped'?'停止于':message.endState==='interrupted'?'中断于':'完成于';return {at:end,label,detail:message.timeSource==='native'?'原生消息时间':message.timeSource==='run'?'根据已保存的本轮结束记录；并非单条消息的精确结束时间':message.timeSource==='recorded-event'?'根据已保存的消息结束事件':'宿主收到消息结束事件的时间'};}
 if(message.timestampKnown!==false&&validTime(message.at))return {at:message.at,label:'记录于',detail:'历史消息只保留了记录时间，没有确切的完成时间'};
 return null;
}
