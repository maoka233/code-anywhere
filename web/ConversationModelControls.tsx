import React from 'react';
import {ChevronDown} from 'lucide-react';
import type {ModelChoice} from '../shared/types.js';
import {availableProviders,providerModels,modelLabel,type ModelRoute} from '../shared/route-selection.js';
import {InlineSelect} from './InlineSelect.js';
import './conversation-models.css';
import {ComposerSelectors} from './ComposerSelectors.js';
const thinkingNames:Record<string,string>={off:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最大'};
const thinkingLabels:Record<string,string>={off:'关闭推理',minimal:'极低思考',low:'低思考',medium:'中等思考',high:'高思考',xhigh:'极高思考',max:'最大思考'};
interface Props {current:ModelRoute;thinking:string;models:ModelChoice[];levels:string[];pendingProvider?:string;disabled:boolean;loading:boolean;onProvider:(provider:string)=>void;onModel:(model:string)=>void;onThinking:(thinking:string)=>void;onSettings:()=>void}
/** Three direct native dropdowns. Routing and thinking still use the parent's
 * existing atomic switch/acknowledgement rules; selecting a provider never sends a prompt. */
export function ConversationModelControls({current,thinking,models,levels,pendingProvider,disabled,loading,onProvider,onModel,onThinking,onSettings}:Props){
 const provider=pendingProvider||current.provider,choices=providerModels(models,provider),providers=availableProviders(models);
 const currentMissing=!!current.provider&&!providers.includes(current.provider);
 const selected=pendingProvider?'':current.model,missingModel=!!selected&&!choices.some(m=>m.id===selected);
 const actual=models.find(m=>m.provider===current.provider&&m.id===current.model);
 const reasonDisabled=disabled||!!pendingProvider;
 const fixed=actual?.reasoningParameterEnabled===false?'参数未启用':levels.length<=1&&!actual?.reasoning?'上游决定':'';
 return <ComposerSelectors columns={3} className={'conversation-model-picker composer-route-fields'+(pendingProvider?' awaiting-model':'')} data-provider={provider}>
  {!providers.length&&!loading?<button type="button" className="inline-configure" aria-label="配置上游" onClick={onSettings}>配置上游<ChevronDown size={13}/></button>:<InlineSelect className="route-provider" label="上游" display={!loading&&currentMissing?(provider||'上游')+'（不可用）':provider||'上游'} value={provider} disabled={disabled||!providers.length} title={'上游：'+(provider||'读取中')+'；只影响当前会话'} onChange={e=>onProvider(e.target.value)}>
   {!provider&&<option value="">{loading?'读取上游…':'配置上游'}</option>}{currentMissing&&<option value={current.provider} disabled>{current.provider}（当前不可用）</option>}{providers.map(p=><option key={p} value={p}>{p}</option>)}
  </InlineSelect>}
  <InlineSelect className="route-model model-picker-trigger" label="模型" display={loading&&!current.model?'读取模型…':pendingProvider?'选择模型':!loading&&missingModel?selected+'（不可用）':selected||'模型'} value={selected} disabled={disabled||!choices.length} title={'模型：'+(selected||'请选择此上游的模型')} onChange={e=>onModel(e.target.value)}>
   {(!selected||pendingProvider)&&<option value="" disabled>{loading?'读取模型…':pendingProvider?'请选择模型':'配置模型'}</option>}{missingModel&&<option value={selected} disabled>{selected}（当前不可用）</option>}{choices.map(m=><option key={m.id} value={m.id}>{modelLabel(m,choices)}</option>)}
  </InlineSelect>
  <InlineSelect className="route-thinking composer-thinking-field" label="推理强度" display={fixed||thinkingNames[thinking]||thinking||'思考'} value={fixed?'fixed':thinking||'off'} disabled={reasonDisabled||!!fixed||levels.length<=1} title={fixed==='参数未启用'?'当前兼容配置禁止发送推理参数；可在上游设置中管理':fixed?'未配置可调档位，不代表已关闭模型推理':'思考强度：'+(thinkingLabels[thinking]||thinking)} onChange={e=>onThinking(e.target.value)}>
   {fixed?<option value="fixed">{fixed}</option>:levels.map(l=><option key={l} value={l}>{thinkingLabels[l]||l}</option>)}
  </InlineSelect>
 </ComposerSelectors>;
}
