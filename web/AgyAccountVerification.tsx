import React,{useEffect,useRef,useState} from 'react';
import {validatedAccountVerificationUrl,type AccountVerificationAction} from '../shared/agy-verification.js';
/** Open/copy only an explicitly returned official challenge. No automated user
 * verification, embedded login webview, URL reconstruction or OAuth replay. */
export function AgyAccountVerification({action,email,busy,onRefresh}:{action?:AccountVerificationAction;email?:string;busy:boolean;onRefresh:()=>void}){
 const field=useRef<HTMLTextAreaElement>(null),[notice,setNotice]=useState('');
 const url=action&&action.availableUntil>Date.now()?validatedAccountVerificationUrl(action.url):undefined;
 useEffect(()=>{setNotice('');},[url]);
 async function copy(){if(!url)return;try{await navigator.clipboard.writeText(url);setNotice('验证链接已复制。');}catch{field.current?.focus();field.current?.select();setNotice('已选中完整链接，可复制或长按复制。');}}
 return <section className="agy-account-verification" aria-label="Google 账号验证">
  <strong>需要在 Google 页面完成账号验证</strong>
  <p className="agy-hint">{email?'请在验证页面使用 '+email+'。':'请在验证页面使用刚才登录的 Google 账号。'}完成后返回这里重新检查，无需再提交登录授权码。</p>
  {url?<><div className="agy-action-row"><a className="primary" href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">打开验证页面</a><button type="button" className="outline" onClick={()=>void copy()}>复制验证链接</button></div>
   <label>Google 官方验证链接 · accounts.google.com<textarea ref={field} className="agy-verification-url" aria-label="Google 官方验证链接" rows={3} readOnly value={url} spellCheck={false}/></label>
  </>:<p className="agy-hint">当前没有可展示的有效验证链接。请重新检查账号，获取官方返回的最新链接。</p>}
  {notice&&<p role="status" className="agy-hint">{notice}</p>}
  <button className="outline" type="button" disabled={busy} onClick={onRefresh}>{busy?'正在检查…':url?'验证后重新检查':'重新获取验证链接'}</button>
  {url&&<small>链接来自本账号最近一次官方检查。如 Google 提示链接已失效，请重新检查以更新链接。</small>}
 </section>;
}
