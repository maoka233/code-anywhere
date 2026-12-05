import type {MessageEndState,MessageTimeSource} from './claude-message-time.js';
import type {ClaudeHistoryVersion} from './claude-history.js';
import type {NativePermissionMode,NativeModelInfo} from './claude-native-settings.js';
import {permissionLabels} from './claude-native-settings.js';
export type ClaudeMode = NativePermissionMode;
export type ClaudeRunState = 'starting' | 'running' | 'waiting' | 'stopping' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export const claudeActive = ['starting','running','waiting','stopping'];
export interface ChatSession {
 id:string; workspace_id:string; title:string; profile_id:string; profile_name:string;
 native_id:string|null; model:string; effort:string; permission_mode:ClaudeMode;
 archived:number; created_at:number; updated_at:number; revision:number;
}
export interface ChatRun {id:string;session_id:string;operation_id:string;state:ClaudeRunState;started_at:number;ended_at:number|null;error:string|null;last_activity:number;phase:string;cost:number|null;}
export interface ChatBlock {type:'text'|'thinking'|'tool'|'image'|'file';mime?:string;size?:number;text?:string;id?:string;name?:string;input?:Record<string,any>;inputText?:string;output?:string;error?:boolean;url?:string;}
export interface ChatMessage {nativeInput?:string;agyTurn?:{stepKey?:string;inputKey?:string;continuation:boolean};id:string;runId:string;role:'user'|'assistant'|'notice';at:number;blocks:ChatBlock[];live?:boolean;parent?:string|null;nativeId?:string;finishedAt?:number;timeSource?:MessageTimeSource;endState?:MessageEndState;timestampKnown?:boolean;undelivered?:boolean;}
export interface ChatTask {nativeState?:string;taskType?:string;id:string;toolId?:string;description:string;state:string;summary?:string;}
export interface ChatApproval {id:string;runId:string;kind:'tool'|'question'|'plan'|'elicitation';tool:string;title:string;description?:string;input:Record<string,any>;at:number;state:'pending'|'answered'|'cancelled';}
export interface ChatMetadata {commands:{name:string;description:string;argumentHint?:string;aliases?:string[]}[];models:NativeModelInfo[];mcp:{name:string;status:string}[];skills:string[];tools:string[];model?:string;permissionMode?:string;effort?:string;observedEffort?:string;settingsAcknowledged?:boolean;settingsWarning?:string;version?:string;nativeId?:string;}
export interface ChatSnapshot {session:ChatSession;workspace:{id:string;name:string;path:string};run:ChatRun|null;messages:ChatMessage[];approvals:ChatApproval[];tasks:ChatTask[];metadata:ChatMetadata;cursor:number;hasMore:boolean;historyVersions?:ClaudeHistoryVersion[];}
export type ChatPatch =
 | {type:'message';message:ChatMessage}
 | {type:'block';id:string;index:number;block:ChatBlock}
 | {type:'delta';id:string;index:number;kind:'text'|'thinking'|'inputText';text:string}
 | {type:'done';id:string;finishedAt?:number;timeSource?:MessageTimeSource;endState?:MessageEndState}
 | {type:'identity';id:string;nativeId:string}
 | {type:'tool_result';toolId:string;output:string;error:boolean}
 | {type:'task';task:ChatTask}
 | {type:'run';run:ChatRun}
 | {type:'approval';approval:ChatApproval}
 | {type:'metadata';metadata:ChatMetadata};
export const emptyClaudeMetadata=():ChatMetadata=>({commands:[],models:[],mcp:[],skills:[],tools:[]});
/** Each delta updates only its message; completed Markdown keeps stable references. */
export function applyChatPatch(snapshot:ChatSnapshot,p:ChatPatch):ChatSnapshot {
 if(p.type==='run')return {...snapshot,run:p.run};
 if(p.type==='metadata')return {...snapshot,metadata:p.metadata};
 if(p.type==='approval')return {...snapshot,approvals:[...snapshot.approvals.filter(a=>a.id!==p.approval.id),p.approval]};
 if(p.type==='task')return {...snapshot,tasks:[...snapshot.tasks.filter(t=>t.id!==p.task.id),p.task]};
 if(p.type==='message'){
  const at=snapshot.messages.findIndex(m=>m.id===p.message.id),messages=[...snapshot.messages];
  if(at<0)messages.push(p.message);else messages[at]=p.message;
  return {...snapshot,messages};
 }
 return {...snapshot,messages:snapshot.messages.map(m=>{
  if(p.type==='tool_result'){
   if(!m.blocks.some(b=>b.type==='tool'&&b.id===p.toolId))return m;
   return {...m,blocks:m.blocks.map(b=>b.id===p.toolId?{...b,output:p.output,error:p.error}:b)};
  }
  if(m.id!==p.id)return m;
  if(p.type==='identity')return {...m,nativeId:p.nativeId};
  if(p.type==='done')return {...m,live:false,...(p.finishedAt?{finishedAt:p.finishedAt,timeSource:p.timeSource||'observed',endState:p.endState||'completed'}:{})};
  const blocks=[...m.blocks];
  if(p.type==='block')blocks[p.index]=p.block;
  else {const old=blocks[p.index]||{type:p.kind==='inputText'?'tool':p.kind};const key=p.kind==='thinking'?'text':p.kind;blocks[p.index]={...old,[key]:String(old[key as keyof ChatBlock]||'')+p.text};}
  return {...m,blocks};
 })};
}
export function textIn(blocks:ChatBlock[]){return blocks.filter(b=>b.type==='text').map(b=>b.text||'').join('\n');}
export const modeLabels:Record<ClaudeMode,string>=permissionLabels;
export const runLabels:Record<ClaudeRunState,string>={starting:'正在连接 Claude',running:'正在执行',waiting:'需要你确认',stopping:'正在停止',completed:'本轮已完成',failed:'执行失败',cancelled:'已停止',interrupted:'执行中断'};
