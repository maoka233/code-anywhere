import {useSyncExternalStore} from 'react';
export const themeOptions=[
  {id:'jade',name:'翡翠',description:'清透浅灰 · 翡翠绿'},
  {id:'ocean',name:'海盐蓝',description:'冷白底色 · 海洋蓝'},
  {id:'violet',name:'鸢尾紫',description:'柔和雾白 · 鸢尾紫'},
  {id:'sand',name:'暖砂',description:'奶油纸感 · 焦糖棕'},
  {id:'graphite',name:'石墨夜',description:'深色石墨 · 冰蓝点缀'},
  {id:'system',name:'跟随系统',description:'浅色翡翠 / 深色石墨'},
] as const;
export type ThemePreference=typeof themeOptions[number]['id'];
export type ResolvedTheme=Exclude<ThemePreference,'system'>;
export const themeStorageKey='pa.appearance';
const changes=new Set<()=>void>();
let preference:ThemePreference='jade',dark=false;
const colors:Record<ResolvedTheme,string>={jade:'#f9f9f9',ocean:'#edf2f8',violet:'#f2eff7',sand:'#f2ece3',graphite:'#111720'};
export function normalizeTheme(value:string|null|undefined):ThemePreference{return themeOptions.some(t=>t.id===value)?value as ThemePreference:'jade';}
export function resolveTheme(value:ThemePreference,isDark:boolean):ResolvedTheme{return value==='system'?(isDark?'graphite':'jade'):value;}
function apply(){
  if(typeof document==='undefined')return;
  const resolved=resolveTheme(preference,dark);
  if(typeof navigator!=='undefined'&&!document.documentElement.dataset.os){
    const ua=(navigator.platform||'')+' '+(navigator.userAgent||'');
    document.documentElement.dataset.os=/Win/i.test(ua)?'windows':/Mac|iPhone|iPad|iPod/i.test(ua)?'apple':'other';
  }
  document.documentElement.dataset.theme=resolved;
  document.documentElement.dataset.appearance=preference;
  document.documentElement.style.colorScheme=resolved==='graphite'?'dark':'light';
  document.documentElement.style.backgroundColor=colors[resolved];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',colors[resolved]);
  for(const change of changes)change();
}
export function setAppearance(value:ThemePreference){preference=normalizeTheme(value);try{localStorage.setItem(themeStorageKey,preference);}catch{}apply();}
function subscribe(callback:()=>void){changes.add(callback);return()=>{changes.delete(callback);};}
export function useAppearance(){const value=useSyncExternalStore(subscribe,()=>preference,()=> 'jade' as ThemePreference);return [value,setAppearance] as const;}
if(typeof window!=='undefined'){
  try{preference=normalizeTheme(localStorage.getItem(themeStorageKey));}catch{}
  const media=window.matchMedia('(prefers-color-scheme: dark)');dark=media.matches;
  media.addEventListener('change',e=>{dark=e.matches;if(preference==='system')apply();});
  window.addEventListener('storage',e=>{if(e.key===themeStorageKey||e.key===null){preference=normalizeTheme(e.newValue);apply();}});
  apply();
}
