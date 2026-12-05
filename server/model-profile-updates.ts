import type {ProviderModel} from '../shared/model-settings.js';
/** Exact official ID supplement for the pinned Pi catalog, not fuzzy model guessing.
 * Source: https://docs.x.ai/developers/models/grok-4.7 (checked 2026-09-22).
 * Gateway-specific aliases such as *-build-fast are not assumed equivalent. */
export function recentModelProfile(id:string):ProviderModel['suggested']|undefined {
 if(id!=='grok-4.7')return undefined;
 return {api:'openai-responses',input:['text','image'],reasoning:true,contextWindow:500000,
  thinkingLevelMap:{off:null,minimal:null,low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:null},
  compat:{supportsReasoningEffort:true,sendSessionAffinityHeaders:true,sessionAffinityFormat:'openai'},
  source:'xAI 官方 Grok 4.7 模型文档 · 2026-09-22'};
}
