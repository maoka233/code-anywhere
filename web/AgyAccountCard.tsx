import React,{useEffect,useRef,useState} from 'react';
import {AgyAccountVerification} from './AgyAccountVerification.js';
import {accountCanUse,accountHealth,accountHealthLabels,type AgyAccount} from '../shared/agy-accounts.js';
function shortModelLabel(name:string):string{
 if(/^gemini models$/i.test(name))return 'Gemini';
 if(/^claude and gpt models$/i.test(name))return 'Claude';
 return name;
}
function shortTime(value?:number):string{
 if(!value)return '尚未检查';
 const d=new Date(value),pad=(n:number)=>String(n).padStart(2,'0');
 return `${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function execCopy(text:string,container:HTMLElement|null):boolean{
 if(typeof document==='undefined'||typeof document.execCommand!=='function')return false;
 const el=document.createElement('textarea');
 el.value=text;el.readOnly=true;el.setAttribute('aria-hidden','true');el.tabIndex=-1;
 el.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none';
 (container||document.body).appendChild(el);
 try{el.focus({preventScroll:true});el.select();el.setSelectionRange(0,text.length);return document.execCommand('copy');}
 catch{return false;}
 finally{el.remove();}
}
export function AgyAccountCard({account:a,busy,onAction,onSelect,onCopyRt,onNotify}:{account:AgyAccount;busy:boolean;onAction:(action:'refresh'|'toggle'|'remove'|'native-login',enabled?:boolean)=>void;onSelect:()=>void;onCopyRt?:()=>Promise<string>;onNotify?:(message:string,isError?:boolean)=>void}){
 const [copying,setCopying]=useState(false),[copied,setCopied]=useState(false),[manualRt,setManualRt]=useState('');
 const cardRef=useRef<HTMLElement>(null),manualRef=useRef<HTMLInputElement>(null),timerRef=useRef<ReturnType<typeof setTimeout>|null>(null),mountedRef=useRef(true);
 useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;if(timerRef.current)clearTimeout(timerRef.current);};},[]);
 async function copyRt(){
  if(!onCopyRt||copying)return;
  setCopying(true);setManualRt('');onNotify?.('',false);
  const tokenPromise=onCopyRt();
  tokenPromise.catch(()=>{});
  try{
   let wrote=false;
   if(typeof ClipboardItem!=='undefined'&&navigator.clipboard?.write){
    try{await navigator.clipboard.write([new ClipboardItem({'text/plain':tokenPromise.then(t=>new Blob([t],{type:'text/plain'}))})]);wrote=true;}catch{wrote=false;}
   }
   const token=await tokenPromise;
   if(!wrote&&navigator.clipboard?.writeText){
    try{await navigator.clipboard.writeText(token);wrote=true;}catch{wrote=false;}
   }
   if(!wrote)wrote=execCopy(token,cardRef.current);
   if(!mountedRef.current)return;
   if(wrote){
    if(timerRef.current)clearTimeout(timerRef.current);
    setCopied(true);
    timerRef.current=setTimeout(()=>{if(mountedRef.current)setCopied(false);},2000);
    onNotify?.(`已复制 ${a.label} 的 RT。`,false);
   }else{
    setManualRt(token);
    requestAnimationFrame(()=>{manualRef.current?.focus();manualRef.current?.select();});
    onNotify?.(`已选中 ${a.label} 的 RT，可复制或长按复制。`,false);
   }
  }catch(e:any){
   if(mountedRef.current)onNotify?.(e?.message||'读取 RT 失败',true);
  }finally{if(mountedRef.current)setCopying(false);}
 }
 const health=a.health||accountHealth(a),fullTime=(value?:number)=>value?new Date(value).toLocaleString():'尚未检查';
 const hint=health==='verification_required'?'Google 要求在浏览器完成账号验证；这不是额度耗尽。验证后点重新检查，通过前暂停调用。':health==='setup_required'?'Google 已保存授权，但普通 CLI 尚未加载凭据。不是额度用尽，也不要重复提交旧授权码；当前账号不会参与调用。':health==='verifying'?'正在首次验证原生账号、模型和额度，通过前不会参与调用。':health==='protocol_error'?'原生查询格式变化，已暂停自动检查；保留上次结果，请核对 CLI 版本。':health==='restricted'?'不是额度耗尽；会低频复查资格，等待额度重置不一定能恢复。':health==='needs_login'?'可能需要重新授权；后台检查不能替代用户授权。':health==='retrying'?(a.lastSuccessAt?'本次状态检查失败，保留上次可用状态、额度与模型目录；后台会重试。':a.credentialSaved&&!a.lastSuccessAt?'授权已保存，首次账号检查尚未通过；没有可用快照，当前暂停调用。':'将自动重试，成功后恢复可用；上次额度与模型目录仍保留。'):health==='cooldown'?'在重置时间后检查实际额度，确认恢复后重新参与路由。':'';
 const showSubline=(a.email&&a.email!==a.label)||!a.email||!a.tier;
 return <section ref={cardRef} className={'agy-account agy-account-compact'+(!a.enabled?' is-disabled':'')} aria-label={'账号 '+a.label}>
  <header><div className="agy-account-head-main"><div className="agy-account-title"><strong>{a.label}</strong>{a.tier&&<em className="agy-tier-badge" data-tier={a.tier}>{a.tier}</em>}<span className="agy-account-health" data-health={health}>{!a.enabled?'已停用 · ':''}{a.refreshing?'检查中…':accountHealthLabels[health]}</span></div>{showSubline&&<small>{a.email&&a.email!==a.label?a.email+(!a.tier?' · ':''):!a.email?'邮箱待同步'+(!a.tier?' · ':''):''}{!a.tier?(a.refreshing||health==='verifying'?'正在同步套餐…':'套餐待同步'):''}</small>}</div>
   <label className="agy-checkbox"><input aria-label={a.label+' 参与路由'} type="checkbox" disabled={busy} checked={a.enabled} onChange={e=>onAction('toggle',e.target.checked)}/>参与路由</label></header>
  {a.error&&<p className="inline-error">{a.error}</p>}{hint&&<p className="agy-hint">{hint}</p>}
  {(health==='verification_required'||!!a.verificationAction)&&<AgyAccountVerification action={a.verificationAction} email={a.email} busy={busy||!!a.refreshing} onRefresh={()=>onAction('refresh')}/>}
  <div className="agy-quota-grid">{a.quotas.length?a.quotas.map(q=>{const pct=Math.round(q.remaining*100),win=q.window==='weekly'?'7天':q.window==='5h'?'5h':q.window||'额度';return <div className="agy-quota-row" key={q.model+':'+q.window} title={`${q.model} · ${win} · 剩余 ${pct}%`+(q.resetAt?' · '+fullTime(q.resetAt)+' 重置':'')}><span className="agy-quota-name">{shortModelLabel(q.model)} <i>{win}</i></span><progress aria-label={a.label+' '+q.model+' '+q.window+' 剩余额度'} max={1} value={q.remaining}/><b className={'agy-quota-pct'+(pct<=15?' is-low':'')}>{pct}%</b></div>;}):<p className="agy-hint agy-quota-empty">暂无成功的额度快照，不代表额度为零。</p>}</div>
  <div className="agy-account-checks" title={'上次检查：'+fullTime(a.lastCheckedAt||a.updatedAt)+(a.nextRefreshAt?' · 下次自动检查：'+fullTime(a.nextRefreshAt):'')}><small>上次检查 {shortTime(a.lastCheckedAt||a.updatedAt)}</small><small>{a.refreshing?'· 正在只读查询':'· '+(a.nextRefreshAt?'下次自动检查 '+shortTime(a.nextRefreshAt):health==='protocol_error'?'自动检查已暂停':'等待登录完成')}</small>{!a.enabled&&<small>· 状态恢复也不会擅自启用</small>}</div>
  <div className="agy-account-footer">
   <div className="agy-action-row">{a.canCompleteNativeLogin&&<button type="button" className="primary" disabled={busy||a.refreshing} onClick={()=>onAction('native-login')}>完成原生 CLI 登录</button>}<button type="button" className="outline" disabled={busy||a.refreshing} onClick={()=>onAction('refresh')}>{a.refreshing?'正在检查…':'刷新状态与模型'}</button><button type="button" className="outline" disabled={busy||!accountCanUse(a,'')} onClick={onSelect}>使用此账号</button>{onCopyRt&&<button type="button" className="outline" disabled={copying||a.state==='login_pending'} onClick={()=>void copyRt()}>{copying?'正在复制…':copied?'已复制RT':'复制RT'}</button>}<button type="button" className="text-button" disabled={busy||a.refreshing} onClick={()=>onAction('remove')}>移除</button></div>
   {!!a.models?.length&&<details className="agy-account-models"><summary>支持的模型（{a.models.length}）</summary>{a.models.map(m=><div key={m.value}><span>{m.label}</span><code>{m.value}</code></div>)}</details>}
  </div>
  {manualRt&&<div className="agy-rt-manual"><input ref={manualRef} type="text" readOnly value={manualRt} aria-label={a.label+' RT'} spellCheck={false} autoComplete="off" onFocus={e=>e.currentTarget.select()}/><button type="button" className="text-button" onClick={()=>setManualRt('')}>隐藏</button></div>}
 </section>;
}
