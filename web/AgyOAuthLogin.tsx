import {AgyAccountVerification} from './AgyAccountVerification.js';
import React,{useEffect,useRef,useState} from 'react';
import {agyLoginActive,type AgyLoginView} from '../shared/agy-oauth.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
const root='/agy/accounts/login',operationKey='pa.agy.oauth.operation';
export function AgyOAuthLogin({api,onAccountsChanged,repairAccountId,onRepairHandled}:{api:Api;onAccountsChanged:()=>void;repairAccountId?:string|null;onRepairHandled?:()=>void}){
  const [login,setLogin]=useState<AgyLoginView|null>(null),[code,setCode]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[now,setNow]=useState(Date.now());
  const current=useRef(login),mounted=useRef(false),generation=useRef(0),offset=useRef(0),success=useRef(''),callback=useRef(onAccountsChanged),urlField=useRef<HTMLTextAreaElement>(null),polling=useRef(false);
  current.current=login;callback.current=onAccountsChanged;
  function accept(value:AgyLoginView|null){
    if(!mounted.current)return;
    if(value&&current.current?.loginId===value.loginId&&current.current.updatedAt>value.updatedAt)return;
    if(value){sessionStorage.removeItem(operationKey);setError(previous=>!agyLoginActive(value.state)||value.state==='submitting'||/^(?:无法核对登录状态：|创建登录流程失败：|提交回执未收到|取消结果待核对：)/.test(previous)?'':previous);offset.current=value.serverNow-Date.now();setNow(value.serverNow);if(value.state==='succeeded'){const key=[value.loginId,value.label,value.account?.state,value.account?.checkedAt].join(':');if(success.current!==key){success.current=key;callback.current();}}if(value.state!=='waiting')setCode('');}
    current.current=value;setLogin(value);
  }
  async function refresh(){if(polling.current)return;polling.current=true;const ticket=generation.current,id=current.current?.loginId;try{
    const value=id?await api<AgyLoginView>(root+'/'+id):(await api<{login:AgyLoginView|null}>(root)).login;
    if(ticket===generation.current)accept(value);
  }catch(e:any){if(mounted.current&&ticket===generation.current)setError('无法核对登录状态：'+e.message+'。不会自动重复提交授权码。');}finally{polling.current=false;}}
  useEffect(()=>{mounted.current=true;void refresh();const poll=setInterval(()=>{if(document.visibilityState==='visible'&&(agyLoginActive(current.current?.state)||current.current?.state==='succeeded'&&!['ready','removed'].includes(current.current.account?.state||'')))void refresh();},2000),clock=setInterval(()=>setNow(Date.now()+offset.current),1000);const visible=()=>{if(document.visibilityState==='visible')void refresh();};document.addEventListener('visibilitychange',visible);window.addEventListener('focus',visible);return()=>{mounted.current=false;++generation.current;clearInterval(poll);clearInterval(clock);document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',visible);};},[api]);
  useEffect(()=>{if(repairAccountId){void start(repairAccountId);onRepairHandled?.();}},[repairAccountId]);
  async function start(targetId?:string){if(busy)return;setBusy('start');setError('');setNotice('');setCode('');const ticket=++generation.current;
    const operation=sessionStorage.getItem(operationKey)||crypto.randomUUID();sessionStorage.setItem(operationKey,operation);
    try{const value=await api<AgyLoginView>(targetId?'/agy/accounts/'+targetId+'/native-login':root,{...(!targetId?{label:'Google 账号'}:{}),operation_id:operation,flow_version:2});if(ticket===generation.current){sessionStorage.removeItem(operationKey);accept(value);}}
    catch(e:any){if(mounted.current&&ticket===generation.current){setError('创建登录流程失败：'+e.message);void refresh();}}finally{if(mounted.current)setBusy('');}
  }
  async function submit(){if(!login||login.state!=='waiting'||!code.trim()||busy)return;setBusy('submit');setError('');setNotice('');const id=login.loginId,ticket=generation.current;
    try{const value=await api<AgyLoginView>(root+'/complete',{login_id:id,code,flow_version:2});if(ticket===generation.current){accept(value);setCode('');}}
    catch(e:any){if(mounted.current&&ticket===generation.current){setError(e.status&&e.status<500?e.message:'提交回执未收到，正在核对服务器状态；请勿重复兑换。');void refresh();}}finally{if(mounted.current)setBusy('');}
  }
  async function cancel(){if(!login||busy==='cancel')return;setBusy('cancel');setError('');const ticket=++generation.current;
    try{const value=await api<AgyLoginView>(root+'/cancel',{login_id:login.loginId});if(ticket===generation.current){accept(value);callback.current();}}
    catch(e:any){if(mounted.current){setError('取消结果待核对：'+e.message);void refresh();}}finally{if(mounted.current)setBusy('');}
  }
  async function verifyAccount(){if(!login||busy)return;setBusy('verify');setError('');try{await api('/agy/accounts/'+login.accountId+'/refresh',{});await refresh();callback.current();}catch(e:any){setError('账号检查尚未完成：'+e.message);void refresh();}finally{if(mounted.current)setBusy('');}}
  async function copy(){if(!login?.url)return;try{await navigator.clipboard.writeText(login.url);setNotice('登录 URL 已复制。');}catch{urlField.current?.focus();urlField.current?.select();setNotice('已选中登录链接，可复制或长按复制。');}}
  const active=agyLoginActive(login?.state),seconds=Math.max(0,Math.ceil(((login?.expiresAt||now)-now)/1000)),remaining=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  return <section className="agy-oauth" aria-label="Antigravity 账号登录">
    {!active&&<div className="agy-action-row"><button type="button" className="primary" disabled={!!busy||active} onClick={()=>void start(login?.repair&&login.state!=='succeeded'?login.accountId:undefined)}>{busy==='start'?'正在创建登录…':login?.state==='succeeded'?'添加另一个 Google 账号':login&&!active?'重新获取登录链接':'添加 Google 账号'}</button></div>}
    {error&&<p className="inline-error" role="alert">{error}</p>}{notice&&<p role="status" className="agy-save-notice">{notice}</p>}
    {login&&<div className="agy-pending agy-oauth-pending" data-state={login.state}>{active&&<button type="button" className="text-button agy-oauth-cancel" disabled={busy==='cancel'||login.state==='cancelling'} onClick={()=>void cancel()}>取消登录</button>}
      {login.state==='starting'&&<p role="status">正在生成官方登录链接…</p>}
      {login.state==='waiting'&&<>
        <p className="agy-oauth-countdown" role="status">等待授权码 · 剩余 <strong>{remaining}</strong>（等待窗口 15 分钟）</p>
        {login.repair&&<p className="agy-hint">正在补全同一账号的原生登录{login.expectedEmail?'：请在 Google 页面选择 '+login.expectedEmail:''}。旧授权文件和原账号记录会保留，本次须使用新链接取得的新码。</p>}
        <p className="agy-hint">打开链接完成 Google 授权，在成功页面点 Copy to Clipboard，将授权码粘贴到下方。请使用本次链接取得的码，并尽快提交。</p>
        <label>登录 URL<textarea ref={urlField} className="agy-oauth-url" rows={3} aria-label="Antigravity OAuth 登录 URL" readOnly value={login.url||''}/></label>
        <div className="agy-action-row"><a className="primary" href={login.url} target="_blank" rel="noopener noreferrer">打开 Google 授权</a><button className="outline" type="button" onClick={()=>void copy()}>复制登录 URL</button></div>
        <label>授权码<textarea rows={2} aria-label="Antigravity OAuth 授权码" value={code} onChange={e=>setCode(e.target.value)} placeholder="粘贴授权码，也可粘贴本次官方回调地址" autoComplete="off" autoCapitalize="none" spellCheck={false}/></label>
        <button type="button" className="primary" disabled={!code.trim()||!!busy||seconds===0} onClick={()=>void submit()}>完成登录</button>
      </>}
      {login.state==='submitting'&&<><p role="status">正在兑换授权码并保存凭据…</p><p className="agy-hint">已提交到 Mac，最长等待约 {remaining}。可以关闭面板再回来查看，不要重复提交。</p></>}
      {login.state==='cancelling'&&<p role="status">正在取消并回收本次登录进程…</p>}
      {login.state==='succeeded'&&<><p role="status" className={login.account?.state==='ready'?'agy-save-notice':login.account?.state==='failed'?'inline-error':'agy-hint'}>{login.account?.state==='ready'?'账号验证通过，授权已保存。':login.account?.state==='failed'?'Google 授权已保存，但原生账号检查未通过。':login.account?.state==='removed'?'此前授权已结束，对应账号已移除。':'Google 授权已保存，正在验证原生账号…'}</p><p className="agy-oauth-identity">{login.label}</p>{login.account?.message&&<p className="agy-hint">{login.account.message}</p>}<p className="agy-hint">{login.account?.state==='ready'?'模型和额度见下方账号卡片。':'保存凭据不等于账号可用；首次检查通过前不会参与调用。'} 无需重复提交授权码。</p>{login.account?.canCompleteNativeLogin&&<button type="button" className="primary" disabled={!!busy} onClick={()=>void start(login.accountId)}>完成原生 CLI 登录</button>}{login.account?.requiresGoogleVerification&&<AgyAccountVerification action={login.account.verificationAction} email={login.account.email} busy={!!busy} onRefresh={()=>void verifyAccount()}/>}
      {login.account?.state==='failed'&&!login.account.requiresGoogleVerification&&<button type="button" className="outline" disabled={!!busy} onClick={()=>void verifyAccount()}>重新检查账号</button>}</>}
      {login.error&&<div className={['failed','expired','interrupted'].includes(login.state)?'inline-error':'agy-hint'} role="status"><p>{login.error.message}</p><small>状态代码：{login.error.code}</small>{login.error.detail&&<details><summary>查看脱敏错误详情</summary><pre>{login.error.detail}</pre></details>}</div>}

    </div>}
  </section>;
}
