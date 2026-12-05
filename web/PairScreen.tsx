import {BrandMark} from './BrandMark.js';
import React,{useEffect,useState} from 'react';
import {ShieldCheck,LoaderCircle,Palette,ArrowUpRight} from 'lucide-react';
import {parsePairingCode} from '../shared/pairing.js';
import {themeOptions,useAppearance} from './appearance.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
function recoveryLink(origin:string,code:string){
  try{const u=new URL(origin);if(u.protocol!=='https:')return '';u.pathname='/';u.search='';u.hash='pair='+encodeURIComponent(parsePairingCode(code));return u.href;}catch{return '';}
}
function unencryptedRemote(){return location.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname);}
export function PairScreen({api,onPaired,initialError}:{api:Api;onPaired:()=>void;initialError:string}){
  const [code,setCode]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('pair')||''),[error,setError]=useState(initialError),[busy,setBusy]=useState(false),[recovery,setRecovery]=useState('');
  const [appearance,setAppearance]=useAppearance();
  useEffect(()=>{if(location.hash.includes('pair='))history.replaceState(null,'',location.pathname);},[]);
  async function submit(e:React.FormEvent){
    e.preventDefault();setBusy(true);setError('');setRecovery('');
    try{
      const parsed=parsePairingCode(code);
      // An old HTTP tab may still be loaded when the server is upgraded. Never
      // post a pairing code from that tab; move to the same host over HTTPS.
      if(unencryptedRemote()){
        const https=new URL(location.href);https.protocol='https:';
        const link=recoveryLink(https.origin,parsed);
        if(link){location.replace(link);return;}
        throw Error('请先用 HTTPS 打开此网站，再输入配对码。');
      }
      await api('/pair',{code:parsed,name:/Mobile|Android|iPhone/.test(navigator.userAgent)?'我的手机':'我的电脑'});
      await api('/me');onPaired();
    }catch(e:any){
      setError(e instanceof TypeError?'暂时连接不到 Mac，请检查网络或服务状态。':e.message);
      if(e.code==='ORIGIN_MISMATCH'&&e.publicOrigin&&e.publicOrigin!==location.origin)setRecovery(recoveryLink(e.publicOrigin,code));
    }finally{setBusy(false);}
  }
  return <div className="pair-page"><div className="pair-card"><div className="wordmark"><BrandMark/><span>Code <em>Anywhere</em></span></div><h1>你的 Mac，<br/>随时在手边。</h1><p>连接一次，随时继续。<br/>对话、文件与任务，由你的 Mac 原生代码引擎执行和保存。</p>
    <form onSubmit={submit}><label htmlFor="pair-code">输入 Mac 上的配对码</label><input id="pair-code" value={code} onChange={e=>{setCode(e.target.value);setRecovery('');}} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="配对码或完整配对链接" required/><button className="primary full" disabled={busy||!code.trim()}>{busy?<LoaderCircle className="spin"/>:<ShieldCheck/>}{busy?'正在连接':'连接我的 Mac'}</button>{error&&<div className="inline-error" role="alert">{error}</div>}
      {recovery&&<div className="pair-recovery"><p>配对码还没有使用。打开正确入口后，代码会自动填入。</p><a className="outline full" href={recovery} referrerPolicy="no-referrer"><ArrowUpRight size={15}/>打开正确的连接入口</a></div>}
    </form><div className="pair-address">当前入口：{location.origin}{unencryptedRemote()?' · 将切换到 HTTPS':''}</div>
    <details className="pair-help"><summary>在哪里找到配对码？</summary><p>在 Mac 的 Code Anywhere 设置中点击“连接另一台设备”，将新链接直接在这台设备打开。也可以在 Mac 项目目录运行 <code>npm run pair</code>。每台新设备使用一个新码，15 分钟内有效，只能使用一次。</p><p>输入框同时支持配对码和完整配对链接。配对后的设备可以执行 Mac 任务，请勿公开分享链接。</p></details>
    <div className="pair-appearance"><label className="text-button"><Palette size={14}/><select aria-label="配对页配色" value={appearance} onChange={e=>setAppearance(e.target.value as any)}>{themeOptions.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div><div className="pair-footer">多原生引擎 · 你的设备 · 你的会话</div>
  </div></div>;
}
