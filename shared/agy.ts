import type {ChatMessage, ChatRun, ChatTask, ChatPatch} from './claude-chat.js';
import type {Workspace} from './types.js';
import type {AgyLaunchOptions} from './agy-controls.js';

/** These message/run types are presentation records, not Claude's wire protocol. */
export type AgyEffort = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type AgyPermission = 'native' | 'confirm' | 'bypass';
export const agyActive = ['starting', 'running', 'waiting', 'stopping'] as const;
export function agyRunning(state?: string): boolean { return agyActive.some(s => s === state); }
export interface AgySession {
  id: string; workspace_id: string; title: string; native_id: string | null;
  model: string; effort: AgyEffort; permission_mode: AgyPermission; launch?:AgyLaunchOptions;
  archived: number; created_at: number; updated_at: number; revision: number; account_id?:string|null;account_mode?:'auto'|'manual';
}
export interface AgyModel { value: string; label: string; availableAccounts?:number; supportingAccounts?:number; accounts?:Array<{id:string;label:string;available:boolean;enabled:boolean}>; }
export interface AgyUsage { [key: string]: number; }
export interface AgyRun extends ChatRun {
  usage: string | null;
  native_status: string | null;
}
export interface AgyApproval {
  id: string; session_id: string; run_id: string; conversation_id: string;
  tool: string; input: Record<string, unknown>; at: number; expires_at: number;
  kind?:'tool'|'question'|'plan'; state: 'pending' | 'answered' | 'cancelled'; allow?: boolean; background?:boolean;
  answers?:Record<string,string|string[]>; message?:string;
}
export interface AgyMetadata {
  lastResultEvidence?:{runId:string;decision:string;rawStatus:string;status:string;inputKey?:string;finalKey?:string;historicalErrorIndex?:number;currentErrorIndex?:number;recoveredErrorIndices?:number[];usageScope?:string};
  attachmentDelivery?:{runId:string;operation:string;state:'pending'|'native-confirmed';images:number;nativeKey?:string};
  nativeUndoPending?:import('./agy-history.js').AgyNativeUndoPending;
  version?: string; model?: string; effort?: string; nativeId?: string;
  tools: string[]; permissionMode?: string;
  usageCumulative?: AgyUsage; nativeDurationCumulative?: number;
  fullyIdle?: boolean; hookObserved?: boolean;
  checkpoints?:Array<{conversationId:string;index:number;state:string;at:number;usage?:AgyUsage}>;
  structuredOutput?:unknown;
  taskDetails?:Record<string,{name:string;logUri?:string;workspaces:string[]}>;
  artifacts?:Array<{path:string;kind?:string;content?:string;at:number}>;
  pendingAccountSwitch?:string;
  /** Native step keys (`nativeId:index`) of app-generated seamless continuation
   * inputs. They are not page messages and are never rewind points. */
  hiddenInputs?:string[];
}
export interface AgySnapshot {
  session: AgySession; workspace: Workspace; run: AgyRun | null;
  messages: ChatMessage[]; tasks: ChatTask[]; approvals: AgyApproval[];
  metadata: AgyMetadata; cursor: number; hasMore: boolean;
}
export interface AgyStatus {
  installed: boolean; executable: string | null; version: string | null;
  protocolReady: boolean; reason?: string;
  authentication: 'not_checked' | 'required' | 'verified';
  models: AgyModel[]; efforts: string[];modelSource?:'account_pool'|'native_home';
  capabilities: {streamJson: boolean; nativeResume: boolean; images: boolean; attachments?:boolean;
    fileRewind: boolean; hookBridge: 'unverified' | 'observed';};
  compatibility?: {history: 'unchecked'|'checking'|'verified'|'unavailable'; attachments: 'unchecked'|'checking'|'verified'|'unavailable';};
}
export type AgyEvent =
  | {event: 'init'; conversation_id: string; init?: Record<string, any>}
  | {event: 'step_update'; step_update: Record<string, any>}
  | {event: 'result'; result: Record<string, any>};
export const agyPermissionLabels: Record<AgyPermission, string> = {
  native: '原生权限', confirm: '手机确认', bypass: '自动执行',
};
export const agyEffortLabels: Record<AgyEffort, string> = {auto: '随模型设置', low: '低推理', medium: '中等推理', high: '高推理', xhigh: '极高推理', max: '最大推理'};
export type AgyMessagePatch = Extract<ChatPatch, {type:'message'|'block'|'delta'|'done'|'task'|'tool_result'|'identity'}>;
export type AgyPatch = AgyMessagePatch | {type:'run';run:AgyRun} | {type:'approval';approval:AgyApproval} | {type:'metadata';metadata:AgyMetadata} | {type:'session';session:AgySession};
export function applyAgyPatch(s:AgySnapshot,p:AgyPatch):AgySnapshot {
  if(p.type==='run')return {...s,run:p.run};
  if(p.type==='session')return {...s,session:p.session};
  if(p.type==='metadata')return {...s,metadata:p.metadata};
  if(p.type==='approval')return {...s,approvals:[...s.approvals.filter(a=>a.id!==p.approval.id),p.approval]};
  if(p.type==='task')return {...s,tasks:[...s.tasks.filter(t=>t.id!==p.task.id),p.task]};
  if(p.type==='message'){const index=s.messages.findIndex(m=>m.id===p.message.id),messages=[...s.messages];if(index<0)messages.push(p.message);else messages[index]=p.message;return {...s,messages};}
  return {...s,messages:s.messages.map(m=>{
    if(p.type==='tool_result'){if(!m.blocks.some(b=>b.id===p.toolId))return m;return {...m,blocks:m.blocks.map(b=>b.id===p.toolId?{...b,output:p.output,error:p.error}:b)};}
    if(m.id!==p.id)return m;
    if(p.type==='identity')return {...m,nativeId:p.nativeId};
    if(p.type==='done')return {...m,live:false,finishedAt:p.finishedAt,timeSource:p.timeSource,endState:p.endState};
    const blocks=[...m.blocks];
    if(p.type==='block')blocks[p.index]=p.block;
    else{const old=blocks[p.index]||{type:p.kind==='inputText'?'tool':p.kind},key=p.kind==='thinking'?'text':p.kind;blocks[p.index]={...old,[key]:String(old[key as keyof typeof old]||'')+p.text};}
    return {...m,blocks};
  })};
}

/** Cumulative native usage must never be added to each turn's usage. A reset
 * means the native process started a fresh counter scope, not negative usage. */
export function agyUsageDelta(current: unknown, prior?: AgyUsage): AgyUsage {
  if (!current || typeof current !== 'object' || Array.isArray(current)) return {};
  const result: AgyUsage = {};
  for (const [key, value] of Object.entries(current)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
    const before = prior?.[key];
    result[key] = before !== undefined && value >= before ? value - before : value;
  }
  return result;
}
