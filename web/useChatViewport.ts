import {useLayoutEffect} from 'react';
/** Share one visual viewport across conversation, composer and dialogs. No React render per resize. */
export function useChatViewport(){
 useLayoutEffect(()=>{
  const root=document.documentElement,view=window.visualViewport;let frame=0;
  const apply=()=>{frame=0;if(view&&Math.abs(view.scale-1)>.02)return;
   const height=Math.round(view?.height||innerHeight),top=Math.max(0,Math.round(view?.offsetTop||0));
   root.style.setProperty('--viewport-height',height+'px');root.style.setProperty('--viewport-offset-top',top+'px');
  };
  const resize=()=>{if(!frame)frame=requestAnimationFrame(apply);};apply();
  window.addEventListener('resize',resize);view?.addEventListener('resize',resize);view?.addEventListener('scroll',resize);
  return()=>{cancelAnimationFrame(frame);window.removeEventListener('resize',resize);view?.removeEventListener('resize',resize);view?.removeEventListener('scroll',resize);};
 },[]);
}
