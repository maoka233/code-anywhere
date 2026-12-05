import React,{useState} from 'react';
import {createPortal} from 'react-dom';
import {Check,Monitor,Palette} from 'lucide-react';
import {Modal} from './Modal.js';
import {themeOptions,useAppearance} from './appearance.js';
export function AppearanceSettings(){
  const [selected,setTheme]=useAppearance();
  return <section className="appearance-settings"><div className="appearance-heading"><Palette size={19}/><div><h3>选一种喜欢的配色</h3><p>立即生效，只改变外观。每台设备分别记住选择。</p></div></div>
    <div className="theme-grid" role="radiogroup" aria-label="配色皮肤">{themeOptions.map(theme=><button key={theme.id} type="button" role="radio" aria-checked={selected===theme.id} aria-label={'配色：'+theme.name} className={'theme-option '+(selected===theme.id?'chosen':'')} onClick={()=>setTheme(theme.id)}>
      <span className="theme-preview" data-palette={theme.id==='system'?'jade':theme.id} aria-hidden="true"><span className="preview-sidebar"><i/><b/><i/><i/></span><span className="preview-content"><span className="preview-heading"/><span className="preview-user"/><span className="preview-answer"/><span className="preview-composer"><i/></span></span>{theme.id==='system'&&<span className="system-theme-half" data-palette="graphite"><Monitor size={21}/></span>}</span>
      <span className="theme-option-title"><strong>{theme.name}</strong>{selected===theme.id&&<Check size={16}/>}</span><small>{theme.description}</small>
    </button>)}</div><p className="appearance-note">切换配色不会重载会话、停止任务或更换模型。选择“跟随系统”后，随设备的深浅色设置自动变化。</p>
  </section>;
}
export function AppearanceDialog({onClose}:{onClose:()=>void}){
  return createPortal(<Modal title="外观配色" onClose={onClose} className="cc-dialog appearance-modal"><AppearanceSettings/></Modal>,document.body);
}
export function AppearanceButton({className='cc-icon',label='外观配色',iconSize=18}:{className?:string;label?:string;iconSize?:number}){
  const [open,setOpen]=useState(false);
  return <><button type="button" className={className} aria-label={label} title="外观配色" onClick={()=>setOpen(true)}><Palette size={iconSize}/></button>{open&&<AppearanceDialog onClose={()=>setOpen(false)}/>}</>;
}
