import {useCallback,useEffect,useRef,useState} from 'react';

export type AuthState = 'loading' | 'paired' | 'unpaired' | 'unreachable';
type Api = <T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
/** Only an explicit authentication response proves that pairing is missing. */
export function authFailureState(error:unknown):'unpaired'|'unreachable' {
  return (error as {status?:number})?.status === 401 ? 'unpaired' : 'unreachable';
}
export function useConnectionAuth(api:Api) {
  const [auth,setAuth]=useState<AuthState>('loading'),[bootError,setBootError]=useState('');
  const pending=useRef<Promise<void>|null>(null),mounted=useRef(false),currentAuth=useRef(auth);
  currentAuth.current=auth;
  const boot=useCallback(()=>{
    if(pending.current)return pending.current;
    pending.current=(async()=>{
      try {
        await api('/me');if(!mounted.current)return;
        if(location.hash.includes('pair='))history.replaceState(null,'',location.pathname);
        setBootError('');setAuth('paired');
      } catch(error) {
        if(!mounted.current)return;
        const state=authFailureState(error);
        if(state!=='unreachable'||currentAuth.current!=='paired')setAuth(state);
        setBootError(state==='unreachable'?'暂时连接不到 Mac，正在自动恢复连接。已有配对和草稿会保留。':'');
      }
    })().finally(()=>{pending.current=null;});
    return pending.current;
  },[api]);
  useEffect(()=>{mounted.current=true;void boot();return()=>{mounted.current=false;};},[boot]);
  useEffect(()=>{
    if(auth!=='unreachable')return;
    const retry=()=>{if(document.visibilityState==='visible'&&navigator.onLine)void boot();};
    const timer=setInterval(retry,5000);
    window.addEventListener('online',retry);window.addEventListener('pageshow',retry);
    document.addEventListener('visibilitychange',retry);
    return()=>{clearInterval(timer);window.removeEventListener('online',retry);window.removeEventListener('pageshow',retry);document.removeEventListener('visibilitychange',retry);};
  },[auth,boot]);
  return {auth,boot,bootError,recheck:boot};
}
