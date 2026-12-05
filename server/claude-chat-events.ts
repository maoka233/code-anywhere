import {randomUUID} from 'node:crypto';
import {validTime} from '../shared/claude-message-time.js';
import type {ChatBlock,ChatPatch,ChatMessage} from '../shared/claude-chat.js';
const bounded=(s:unknown,max=64000)=>String(s??'').slice(0,max);
export function nativeBlock(b:any):ChatBlock|undefined {
 if(b?.type==='text')return {type:'text',text:bounded(b.text,512000)};
 if(b?.type==='thinking')return {type:'thinking',text:bounded(b.thinking,128000)};
 if(b?.type==='tool_use')return {type:'tool',id:b.id,name:b.name,input:b.input||{}};
 return undefined;
}
/** Native structured events only. ANSI output is never parsed into messages. */
export class ClaudeEventProjector {
 stream:{nativeId:string;id:string;index:number}|null=null;
 completed=new Set<string>();
 constructor(public runId:string,public emit:(p:ChatPatch)=>void){}
 message(id:string,blocks:ChatBlock[],parent?:string|null):ChatMessage{return {id,runId:this.runId,role:'assistant',at:Date.now(),blocks,live:true,parent};}
 consume(raw:any){
  if(raw.type==='stream_event'){
   const e=raw.event,parent=raw.parent_tool_use_id||null;
   if(e.type==='message_start'){
    const id='a:'+parent+':'+e.message.id;this.stream={nativeId:e.message.id,id,index:0};
    this.emit({type:'message',message:this.message(id,[],parent)});return;
   }
   const s=this.stream;if(!s)return;
   if(e.type==='content_block_start'){
    if(!Number.isInteger(e.index)||e.index<0||e.index>2000)return;
    s.index=e.index;const block=nativeBlock(e.content_block);if(block)this.emit({type:'block',id:s.id,index:e.index,block});
   }
   if(e.type==='content_block_delta'){
    if(!Number.isInteger(e.index)||e.index<0||e.index>2000)return;
    const d=e.delta;const kind=d.type==='text_delta'?'text':d.type==='thinking_delta'?'thinking':d.type==='input_json_delta'?'inputText':null;
    if(kind)this.emit({type:'delta',id:s.id,index:e.index,kind,text:bounded(d.text??d.thinking??d.partial_json,64000)});
   }
   if(e.type==='message_stop'){this.emit({type:'done',id:s.id,finishedAt:Date.now(),timeSource:'observed',endState:'completed'});this.stream=null;}
   return;
  }
  if(raw.type==='assistant'){
   // Each complete content block can arrive in a separate SDK message sharing
   // one model-message id. It replaces the in-progress block, never appends its text.
   if(raw.uuid&&this.completed.has(raw.uuid))return;if(raw.uuid)this.completed.add(raw.uuid);
   const blocks=(raw.message?.content||[]).map(nativeBlock).filter(Boolean) as ChatBlock[];
   const current=this.stream;
   if(current&&current.nativeId===raw.message?.id&&!raw.parent_tool_use_id){
    for(let i=0;i<blocks.length;i++)this.emit({type:'block',id:current.id,index:current.index+i,block:blocks[i]});
   }else if(blocks.length){
    const id='c:'+(raw.uuid||randomUUID()),nativeAt=validTime(raw.timestamp);this.emit({type:'message',message:{...this.message(id,blocks,raw.parent_tool_use_id),nativeId:raw.uuid,live:false,finishedAt:nativeAt||Date.now(),timeSource:nativeAt?'native':'observed',endState:'completed'}});
   }
   return;
  }
  if(raw.type==='user')for(const block of Array.isArray(raw.message?.content)?raw.message.content:[]){
   if(block.type==='tool_result')this.emit({type:'tool_result',toolId:block.tool_use_id,output:bounded(typeof block.content==='string'?block.content:(block.content||[]).filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('\n')),error:!!block.is_error});
  }
  if(raw.type==='system'&&['task_started','task_progress','task_notification'].includes(raw.subtype)){
   this.emit({type:'task',task:{id:raw.task_id,toolId:raw.tool_use_id,description:bounded(raw.description||raw.summary||'后台任务',300),state:raw.status||'running',summary:bounded(raw.summary||'',4000)}});
  }
  if(raw.type==='system'&&raw.subtype==='compact_boundary')this.emit({type:'message',message:{id:'notice:'+(raw.uuid||randomUUID()),runId:this.runId,role:'notice',at:Date.now(),blocks:[{type:'text',text:'Claude 已完成原生上下文压缩。'}]}});
  if(raw.type==='system'&&raw.subtype==='local_command_output'&&typeof raw.content==='string')this.emit({type:'message',message:{id:'notice:'+(raw.uuid||randomUUID()),runId:this.runId,role:'notice',at:Date.now(),blocks:[{type:'text',text:bounded(raw.content)}]}});
 }
}
