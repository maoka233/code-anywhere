import React,{useEffect,useId,useState} from 'react';
import {Plus,Check} from 'lucide-react';
import {Modal} from './Modal.js';
import {AppearanceSettings} from './AppearanceSettings.js';
import type {ClaudeConnection} from '../shared/claude-connections.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
interface State {profiles:ClaudeConnection[];defaultProfileId:string;importable:{name:string;baseUrl:string;protocol:string;models:string[];importedId:string|null}[]}
export function ClaudeConnectionsDialog({api,onClose,onChanged}:{api:Api;onClose:()=>void;onChanged:()=>void}){
 const id=useId(),[tab,setTab]=useState<'connections'|'appearance'>('connections');
 const [state,setState]=useState<State>({profiles:[],defaultProfileId:'',importable:[]}),[edit,setEdit]=useState<ClaudeConnection|null|undefined>(undefined);
 const [name,setName]=useState(''),[url,setUrl]=useState(''),[key,setKey]=useState(''),[model,setModel]=useState(''),[authMode,setAuthMode]=useState<ClaudeConnection['authMode']>('api-key'),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const reload=async()=>setState(await api('/claude/profile-state'));
 useEffect(()=>{void reload().catch(e=>setError(e.message));},[]);
 function start(p:ClaudeConnection|null){setEdit(p);setName(p?.name||'');setUrl(p?.baseUrl||'');setKey('');setModel(p?.model||'');setAuthMode(p?.authMode||'api-key');setError('');}
 async function perform(fn:()=>Promise<unknown>){if(busy)return;setBusy(true);setError('');try{await fn();await reload();onChanged();}catch(e:any){setError(e.message);}finally{setBusy(false);}}
 const dirty=edit!==undefined&&(!!key||name!==(edit?.name||'')||url!==(edit?.baseUrl||'')||model!==(edit?.model||'')||authMode!==(edit?.authMode||'api-key'));
 return <Modal title="Claude 连接配置" onClose={onClose} dirty={dirty} busy={busy} className="cc-dialog engine-settings-dialog">
  <nav className="settings-tabs" aria-label="Claude 设置分类">{([['connections','连接配置'],['appearance','外观']] as const).map(([value,label])=><button type="button" id={id+'-'+value+'-tab'} aria-pressed={tab===value} aria-controls={id+'-'+value} className={tab===value?'active':''} key={value} onClick={()=>setTab(value)}>{label}</button>)}</nav>
  <section id={id+'-connections'} aria-labelledby={id+'-connections-tab'} className="settings-panel cc-form" hidden={tab!=='connections'}>
   {error&&<p role="alert" className="cc-error">{error}</p>}
   {edit===undefined?<>
    <p>这里的上游都可编辑。新对话使用明确设置的默认连接，不再读取本机全局上游；已有会话不会被默认设置切换。Claude 直接使用原生 Messages 接口，协议转换由上游负责。</p>
    {state.profiles.map(p=><div className="cc-profile" key={p.id} data-profile-id={p.id}><strong>{p.name}{p.isDefault&&<small><Check size={12}/> 新对话默认</small>}</strong><small>{p.baseUrl}</small><span>{p.model||'上游默认模型'} · Anthropic Messages</span>{p.sourceProvider&&<small>{p.hasKey?`密钥来源：Pi / ${p.sourceProvider}，可在编辑中换为独立密钥`:`来源 Pi / ${p.sourceProvider} 已移除或变更，请编辑补充密钥`}</small>}<div className="cc-profile-actions"><button className="cc-secondary" disabled={busy} onClick={()=>start(p)}>编辑</button><button className="cc-secondary" disabled={busy||p.isDefault} onClick={()=>void perform(()=>api('/claude/profiles/default',{id:p.id}))}>{p.isDefault?'已是默认':'设为默认'}</button><button className="cc-secondary" disabled={busy} onClick={()=>void perform(()=>api('/claude/profiles/'+p.id,undefined,'DELETE'))}>删除</button></div></div>)}
    {!state.profiles.length&&<p>还没有连接，请添加网关或导入 Pi 中已有的上游。</p>}
    <button className="cc-primary" disabled={busy} onClick={()=>start(null)}><Plus size={16}/>添加网关</button>
    {state.importable.length>0&&<details className="cc-import-providers"><summary>从 Pi 导入上游</summary><p>仅导入地址、模型和密钥引用；上游必须支持 /v1/messages。客户端不会转换协议。</p>{state.importable.map(p=><div className="cc-profile" key={p.name}><strong>{p.name}</strong><small>{p.baseUrl}</small><button className="cc-secondary" disabled={busy||!!p.importedId} onClick={()=>void perform(()=>api('/claude/profiles/import',{name:p.name,makeDefault:!state.defaultProfileId}))}>{p.importedId?'已导入':'导入到 Claude'}</button></div>)}</details>}
   </>:<form onSubmit={e=>{e.preventDefault();void perform(async()=>{await api('/claude/profiles',{...(edit?{id:edit.id}:{}),name,baseUrl:url,...(key?{apiKey:key}:{}),model,protocol:'anthropic',authMode,effort:edit?.effort||''});setKey('');setEdit(undefined);});}}>
    <button type="button" className="cc-secondary" disabled={busy} onClick={()=>{setKey('');setEdit(undefined);}}>返回配置列表</button>
    <label>名称<input aria-label="聊天连接名称" value={name} onChange={e=>setName(e.target.value)} required/></label>
    <label>网关地址<input aria-label="聊天网关地址" type="url" value={url} onChange={e=>setUrl(e.target.value)} required autoCapitalize="off" autoCorrect="off"/></label>
    <label>认证方式<select aria-label="聊天网关认证方式" value={authMode} onChange={e=>setAuthMode(e.target.value as any)}><option value="api-key">x-api-key</option><option value="bearer">Bearer token</option></select></label>
    <label>API Key<input aria-label="聊天网关密钥" type="password" value={key} onChange={e=>setKey(e.target.value)} autoComplete="new-password" placeholder={edit?.sourceProvider?'留空继续沿用 Pi 保存的密钥':edit?'留空保留已有密钥':'仅保存到 Mac'}/></label>
    <label>默认模型<input aria-label="聊天默认模型" value={model} onChange={e=>setModel(e.target.value)} placeholder="填写此上游的实际模型 ID"/></label>
    <button className="cc-primary" disabled={busy}>保存</button>
   </form>}
  </section>
  <section id={id+'-appearance'} aria-labelledby={id+'-appearance-tab'} className="settings-panel" hidden={tab!=='appearance'}><AppearanceSettings/></section>
 </Modal>;
}
