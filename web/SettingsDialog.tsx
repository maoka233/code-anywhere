import {BrandMark} from './BrandMark.js';
import React,{useEffect,useId,useRef,useState} from 'react';
import {Smartphone,Copy,Monitor,LogOut,LoaderCircle,RefreshCw} from 'lucide-react';
import {Modal} from './Modal.js';
import {ProviderSettings,type CurrentProviderSession} from './ProviderSettings.js';
import {AppearanceSettings} from './AppearanceSettings.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
export function SettingsDialog({api,onClose,notify,onChanged,onLogout,currentSession,onSessionChanged}:{api:Api;onClose:()=>void;notify:(text:string)=>void;onChanged:()=>void;onLogout:()=>void;currentSession?:CurrentProviderSession;onSessionChanged?:()=>Promise<void>}){
 const id=useId(),body=useRef<HTMLDivElement>(null),alive=useRef(true);
 const [tab,setTab]=useState('connection'),[openedModels,setOpenedModels]=useState(false),[devices,setDevices]=useState<any[]>([]),[piVersion,setPiVersion]=useState('0.86.1'),[pair,setPair]=useState(''),[pairing,setPairing]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState('');
 async function loadDevices(){setLoading(true);setError('');try{const [d,me]=await Promise.all([api('/devices'),api<any>('/me').catch(()=>null)]);if(alive.current){setDevices(d);if(typeof me?.piVersion==='string'&&me.piVersion)setPiVersion(me.piVersion);}}catch(e:any){if(alive.current)setError(e.message);}finally{if(alive.current)setLoading(false);}}
 useEffect(()=>{alive.current=true;void loadDevices();return()=>{alive.current=false;};},[]);
 function chooseTab(value:string){setTab(value);if(value==='model')setOpenedModels(true);body.current?.scrollTo({top:0});}
 return <Modal title="设置" onClose={onClose} wide busy={pairing} className="settings-dialog app-sheet">
  <nav className="settings-tabs" aria-label="设置分类">{[['connection','设备连接'],['model','模型上游'],['appearance','外观'],['about','关于']].map(([value,label])=><button type="button" id={id+'-'+value+'-tab'} aria-pressed={tab===value} aria-controls={id+'-'+value} className={tab===value?'active':''} key={value} onClick={()=>chooseTab(value)}>{label}</button>)}</nav>
  <div className="settings-body" ref={body}>
   {/* Keep drafts mounted when switching sections; keys stay in memory only. */}
   {openedModels&&<section id={id+'-model'} aria-labelledby={id+'-model-tab'} className="settings-panel" hidden={tab!=='model'}><ProviderSettings api={api} notify={notify} onChanged={onChanged} currentSession={currentSession} onSessionChanged={onSessionChanged}/></section>}
   <section id={id+'-appearance'} aria-labelledby={id+'-appearance-tab'} className="settings-panel" hidden={tab!=='appearance'}><AppearanceSettings/></section>
   <section id={id+'-connection'} aria-labelledby={id+'-connection-tab'} className="settings-panel connection-settings" hidden={tab!=='connection'}>
    <div className="settings-section-heading"><h3>设备连接</h3><p>配对一次，随时继续同一段对话。</p></div>
    <div className="connection-invite"><div><strong>连接另一台设备</strong><p>为新设备生成独立链接，不会退出已连接的设备。</p></div><button type="button" className="primary" disabled={pairing} onClick={async()=>{setPairing(true);setError('');try{const p=await api('/pairing',{});setPair(p.url);}catch(e:any){setError(e.message);}finally{setPairing(false);}}}><Smartphone size={17}/>{pairing?'正在生成':'连接另一台设备'}</button></div>
    {pair&&<div className="pair-link"><input value={pair} readOnly aria-label="新设备配对链接"/><button type="button" className="outline" onClick={()=>navigator.clipboard.writeText(pair).then(()=>notify('链接已复制，15 分钟内有效')).catch(()=>setError('复制未成功，请手动复制链接'))}><Copy size={16}/>复制</button></div>}
    {error&&<div className="settings-error inline-error" role="alert"><span>{error}</span><button type="button" className="text-button" onClick={()=>void loadDevices()}><RefreshCw size={15}/>重试读取设备</button></div>}
    <h4 className="settings-group-label">已连接的设备</h4>
    {loading?<p className="settings-loading" role="status"><LoaderCircle className="spin" size={18}/>正在读取设备…</p>:<div className="devices">{devices.map(d=><div key={d.id}><Monitor size={18}/><span><strong>{d.name}</strong><small>最近连接：{new Date(d.last_seen).toLocaleString()}</small></span><button type="button" className="text-button" onClick={async()=>{try{await api('/devices/'+d.id,undefined,'DELETE');setDevices(x=>x.filter(v=>v.id!==d.id));notify('设备授权已撤销');}catch(e:any){setError(e.message);}}}>撤销</button></div>)}{!devices.length&&!error&&<p className="settings-empty">暂无已连接设备</p>}</div>}
    <button type="button" className="text-button disconnect-device" onClick={async()=>{try{await api('/logout',{});onLogout();}catch(e:any){setError(e.message);}}}><LogOut size={17}/>断开当前设备</button>
   </section>
   <section id={id+'-about'} aria-labelledby={id+'-about-tab'} className="settings-panel about" hidden={tab!=='about'}><BrandMark large/><h3>Code Anywhere <span>0.1.0</span></h3><p>Mac 留在家里，本地代码引擎留在 Mac 上。<br/>你在哪里，都能无缝继续同一件事。</p><div className="about-facts"><div className="about-row"><span>已接入引擎</span><strong>Pi {piVersion} · Claude Code · Antigravity</strong></div><div className="about-row"><span>扩展架构</span><strong>支持按原生协议接入 Codex CLI / OpenCode 等</strong></div><div className="about-row"><span>会话存储</span><strong>Mac 本地原生会话与 SQLite 索引</strong></div></div><div className="about-note">关闭界面不会停止任务。Mac 断电、睡眠或服务中断不保证执行继续；中断任务不会自动重放。模型请求发往你选择的上游或原生账户。</div></section>
  </div>
 </Modal>;
}
