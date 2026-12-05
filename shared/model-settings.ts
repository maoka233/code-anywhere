export const thinkingLevels = ['off','minimal','low','medium','high','xhigh','max'] as const;
export type ThinkingLevel = typeof thinkingLevels[number];
export const thinkingNames: Record<ThinkingLevel,string> = {off:'关闭推理',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最大'};
export type ThinkingMap = Partial<Record<ThinkingLevel,string|null>>;
export interface RequestCompat {supportsReasoningEffort?:boolean;sendSessionAffinityHeaders?:boolean;sessionAffinityFormat?:'openai'|'openai-nosession'|'openrouter'}
export function publicCompat(value:any):RequestCompat {
  const result:RequestCompat={};
  for(const key of ['supportsReasoningEffort','sendSessionAffinityHeaders'] as const)if(typeof value?.[key]==='boolean')result[key]=value[key];
  if(['openai','openai-nosession','openrouter'].includes(value?.sessionAffinityFormat))result.sessionAffinityFormat=value.sessionAffinityFormat;
  return result;
}
export function reasoningParameterEnabled(model:any):boolean {
  const format=model?.compat?.thinkingFormat||'openai';
  return !(model?.api==='openai-completions'&&format==='openai'&&model?.compat?.supportsReasoningEffort===false);
}
export interface ProviderModel {
  id: string; name?: string; api?: string|null; reasoning: boolean; thinkingLevelMap?: ThinkingMap;
  input?: string[]; contextWindow?:number; maxTokens?:number; defaultThinking?: string; compat?:RequestCompat;
  suggested?: {api?:string; input?:string[]; contextWindow?:number; maxTokens?:number; reasoning:boolean; thinkingLevelMap?:ThinkingMap; compat?:RequestCompat; source:string};
}
export interface ProviderInfo {name:string; baseUrl:string; api:string; configured:boolean; models:ProviderModel[]; revision?:string}
export interface ExecutionPolicy {maxRetries:number; requestTimeoutMs:number; idleTimeoutMs:number}
export interface ProviderConfig {defaultProvider:string; defaultModel:string; defaultThinking:string; providers:ProviderInfo[]; execution:ExecutionPolicy; revision:string}
export const modelKey = (provider:string,model:string) => JSON.stringify([provider,model]);
export function declaredLevels(model:Pick<ProviderModel,'reasoning'|'thinkingLevelMap'>): ThinkingLevel[] {
  if(!model.reasoning)return ['off'];
  return thinkingLevels.filter(level=>model.thinkingLevelMap?.[level]!==null && (level!=='xhigh'&&level!=='max'||typeof model.thinkingLevelMap?.[level]==='string'));
}
export function explicitMap(levels: string[], existing:ThinkingMap = {}): ThinkingMap {
  return Object.fromEntries(thinkingLevels.map(level=>[level,levels.includes(level)?existing[level]??level:null])) as ThinkingMap;
}
export function thinkingDescription(reasoning:boolean|undefined,levels:string[],value:string):string {
  if(!reasoning && levels.length<=1) return '推理由上游决定';
  if(levels.length===1&&levels[0]!=='off') return `固定${thinkingNames[levels[0] as ThinkingLevel]||levels[0]}推理`;
  return thinkingNames[value as ThinkingLevel] || value;
}
