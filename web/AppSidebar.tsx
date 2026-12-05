import React,{useEffect,useState,type ReactNode} from 'react';
import {Plus,Search,Archive,Monitor,Settings,X} from 'lucide-react';
import {BrandMark} from './BrandMark.js';
import {EngineSwitcher} from './EngineMarks.js';
import {AppearanceButton} from './AppearanceSettings.js';
export interface SidebarProps {
 engine:'pi'|'claude'|'agy';open:boolean;collapsed:boolean;onClose:()=>void;onNew:()=>void;
 query:string;onQuery:(value:string)=>void;archived:boolean;onArchived:(value:boolean)=>void;
 counts?:{active:number;archived:number};onAddWorkspace:()=>void;
 connected:boolean;onSettings:()=>void;children:ReactNode;extra?:ReactNode;
}
/** One visual/navigation shell; engine-specific session actions remain native to their adapters. */
export function AppSidebar({engine,open,collapsed,onClose,onNew,query,onQuery,archived,onArchived,counts,onAddWorkspace,connected,onSettings,children,extra}:SidebarProps){
 const [mobile,setMobile]=useState(()=>matchMedia('(max-width:700px)').matches);
 useEffect(()=>{const m=matchMedia('(max-width:700px)'),change=()=>setMobile(m.matches);m.addEventListener('change',change);return()=>m.removeEventListener('change',change);},[]);
 return <aside className="sidebar app-sidebar" aria-label="会话导航" data-engine={engine} inert={mobile?!open:collapsed}>
  <div className="wordmark"><BrandMark/><span>Code <em>Anywhere</em></span><button className="icon mobile-only" aria-label="关闭会话列表" onClick={onClose}><X size={20}/></button></div>
  <EngineSwitcher current={engine}/>
  <button className="new-chat" onClick={onNew}><Plus size={17}/><span>新对话</span></button>
  <label className="search"><Search size={16}/><input aria-label="搜索会话" placeholder="搜索所有会话或工作区" value={query} onChange={e=>onQuery(e.target.value)}/></label>
  <div className="history-tabs" role="tablist" aria-label="会话分类" title={`统计所有工作区${query.trim()?'中匹配搜索的会话':'的会话'}，折叠分组不改变数量`}><button role="tab" aria-selected={!archived} onClick={()=>onArchived(false)}>最近{counts&&<span>{counts.active}</span>}</button><button role="tab" aria-selected={archived} aria-label="已归档会话" onClick={()=>onArchived(true)}><Archive size={13}/>已归档{counts&&<span>{counts.archived}</span>}</button></div>
  <div className="workspace-tree-heading"><span>工作区</span><button type="button" className="workspace-add-button" aria-label="添加工作区" title="添加工作区" onClick={onAddWorkspace}><Plus size={16}/></button></div>
  {children}
  <div className="sidebar-utilities">
   {extra&&<div className="sidebar-extra">{extra}</div>}
   <div className="host-card"><Monitor size={19}/><div><strong>我的 Mac</strong><small title="关闭页面不会停止正在执行的任务"><span className={'dot '+(!connected?'amber':'')}/>{connected?'已连接':'正在重新连接'}</small></div><AppearanceButton className="icon small" label="侧栏外观配色" iconSize={16}/><button className="icon small" aria-label="设置" onClick={onSettings}><Settings size={17}/></button></div>
  </div>
 </aside>;
}
export function SidebarRow({id,title,subtitle,selected,onSelect,activity,children}:{id:string;title:string;subtitle?:string;selected:boolean;onSelect:()=>void;activity?:{label:string;tone?:string;state?:string}|null;children?:ReactNode}){
 return <div className={'session-row'+(selected?' is-active':'')} data-session-id={id} data-run-state={activity?.state}>
  <button type="button" className={'session'+(selected?' active':'')} aria-current={selected?'true':undefined} onClick={onSelect}>
   <span className="session-copy"><span className="session-title" title={title}>{title}</span>{(subtitle||activity)&&<small className="session-meta">{subtitle&&<span className="session-workspace">{subtitle}</span>}{activity&&<span className={'session-activity '+(activity.tone||'working')} title={activity.label}><span className="session-state-dot" aria-hidden="true"/>{activity.label}</span>}</small>}</span>
  </button>{children}
 </div>;
}
