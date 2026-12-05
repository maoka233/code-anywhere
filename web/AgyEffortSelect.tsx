import React,{useEffect,useState} from 'react';
import {InlineSelect} from './InlineSelect.js';
import {agyEffortLabels,type AgySession,type AgyEffort} from '../shared/agy.js';
import {defaultAgyModelControl,type AgyModelControl} from '../shared/agy-model-controls.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
export function AgyEffortSelect({api,session,disabled=false,compact=true,onChange}:{api:Api;session?:AgySession;disabled?:boolean;compact?:boolean;onChange:(value:AgyEffort)=>void}){
 const key=session?[session.id,session.model,session.account_mode,session.account_id,session.updated_at].join('|'):'';
 const [state,setState]=useState<{key:string;value?:AgyModelControl;error?:string;loading:boolean}>({key:'',loading:false}),[epoch,setEpoch]=useState(0);
 useEffect(()=>{let live=true;if(!session?.model){setState({key,value:defaultAgyModelControl(),loading:false});return;}setState(old=>({key,loading:true,value:old.key===key?old.value:undefined}));api<AgyModelControl>('/agy-chat/'+session.id+'/model-controls').then(value=>{if(live)setState({key,value,loading:false});}).catch((e:any)=>{if(live)setState({key,error:e.message,loading:false});});return()=>{live=false;};},[api,key,epoch]);
 useEffect(()=>{const recheck=()=>setEpoch(x=>x+1);window.addEventListener('online',recheck);window.addEventListener('pa-agy-accounts-changed',recheck);return()=>{window.removeEventListener('online',recheck);window.removeEventListener('pa-agy-accounts-changed',recheck);};},[]);
 const c=state.key===key?state.value:undefined,loading=!!session?.model&&(state.key!==key||state.loading&&!c),available=c?.state==='ready'&&c.adjustable?c.available:[];
 const requested=session?.effort||'auto',value=available.includes(requested as any)&&requested===c?.current?requested:'auto';
 const automatic=c?.current?'随型号（'+(agyEffortLabels[c.current as AgyEffort]||c.current)+'）':'随模型设置';
 const display=loading?'读取强度选项…':!session?.model?'随原生模型':c?.state==='ready'&&!c.adjustable?'模型自带':state.error?'能力待确认':value==='auto'?automatic:agyEffortLabels[value];
 const title=state.error||(!session?.model?'选择具体型号后，显示该型号支持的推理选项':c?.state==='ready'&&!c.adjustable?'这个型号不支持独立 --effort 参数，使用模型自身的推理设置':'仅显示官方 CLI 为当前型号返回的档位；随型号时不附加 --effort');
 const options=<><option value="auto">{c?.state==='ready'&&!c.adjustable?'模型自带（不可单独调整）':automatic}</option>{available.map(v=><option key={v} value={v}>{agyEffortLabels[v]}</option>)}</>;
 if(compact)return <InlineSelect label="Antigravity 推理强度" title={title} display={display} value={value} disabled={disabled||loading||!c?.adjustable} onChange={e=>onChange(e.target.value as AgyEffort)}>{options}</InlineSelect>;
 return <><label>推理强度<select aria-label="Antigravity 执行设置推理强度" title={title} value={value} disabled={disabled||loading||!c?.adjustable} onChange={e=>onChange(e.target.value as AgyEffort)}>{options}</select></label><p className="agy-hint">{title}{state.error&&<button className="text-button" type="button" disabled={disabled||loading} onClick={()=>setEpoch(x=>x+1)}>重新检查</button>}</p></>;
}
