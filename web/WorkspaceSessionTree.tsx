import React,{useEffect,useRef,useState,type ReactNode} from 'react';
import {WorkspaceMenu} from './WorkspaceActions.js';
import type {WorkspaceSelection} from '../shared/workspace-actions.js';
import {ChevronDown,Folder,Plus} from 'lucide-react';
import {readWorkspaceFolds,type SidebarGroup,type SidebarSession} from '../shared/sidebar-sessions.js';
export interface TreeActivity {label:string;tone?:string;state?:string}
interface Props<T extends SidebarSession> {
 engine:'pi'|'claude'|'agy';groups:SidebarGroup<T>[];active:string;query:string;archived:boolean;
 renderSession:(session:T)=>ReactNode;activity?:(session:T)=>TreeActivity|null;
 onCreate?:(workspaceId:string)=>void;onManage?:(selection:WorkspaceSelection)=>void;
}
/** Navigation only: opening a folder never opens/creates a session or starts a
 * worker. Search temporarily reveals matches without changing saved folds. */
export function WorkspaceSessionTree<T extends SidebarSession>({engine,groups,active,query,archived,renderSession,activity,onCreate,onManage}:Props<T>){
 const storageKey='pa.workspaceFolds.v1.'+engine;
 const [folds,setFolds]=useState<Record<string,boolean>>(()=>{try{return readWorkspaceFolds(localStorage.getItem(storageKey));}catch{return {};}});
 const lastActive=useRef(active),searching=!!query.trim();
 const save=(next:Record<string,boolean>)=>{setFolds(next);try{localStorage.setItem(storageKey,JSON.stringify(next));}catch{}};
 useEffect(()=>{const sync=(e:StorageEvent)=>{if(e.key===storageKey)setFolds(readWorkspaceFolds(e.newValue));};window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);},[storageKey]);
 useEffect(()=>{
  if(!active||lastActive.current===active)return;
  const group=groups.find(g=>g.sessions.some(s=>s.id===active));if(!group)return;
  lastActive.current=active;
  if(folds[group.workspace.id])save({...folds,[group.workspace.id]:false});
 },[active,groups]);
 const count=groups.reduce((n,g)=>n+g.sessions.length,0);
 return <nav className="session-list workspace-session-tree" aria-label="会话列表">
  {!count&&<p className="empty-list">{searching?'没有找到相关会话':archived?'暂无已归档会话。归档不会删除记录，之后可在此恢复。':'选择工作区旁的 ＋，开始新对话'}</p>}
  {groups.map(group=>{
   const {workspace,sessions}=group,collapsed=folds[workspace.id]??sessions.length===0,expanded=searching||!collapsed;
   const activities=sessions.map(s=>activity?.(s)).filter((a):a is TreeActivity=>!!a);
   const attention=activities.some(a=>a.tone==='attention');
   const regionId='workspace-sessions-'+engine+'-'+encodeURIComponent(workspace.id);
   return <section key={workspace.id} className={'workspace-group'+(sessions.some(s=>s.id===active)?' has-selection':'')} data-workspace-id={workspace.id}>
    <div className="workspace-group-header">
     <button type="button" className="workspace-group-toggle" aria-label={'工作区：'+workspace.name} aria-expanded={expanded} aria-controls={regionId} aria-disabled={searching||undefined} title={searching?'搜索时展开匹配的会话':workspace.path||workspace.name} onClick={()=>{if(!searching)save({...folds,[workspace.id]:!collapsed});}}>
      <ChevronDown className="workspace-chevron" size={12}/><Folder size={17}/><span className="workspace-group-name">{workspace.name}</span>
      {activities.length>0&&<span className={'workspace-group-activity'+(attention?' attention':'')} title={activities.length+' 个任务进行中'} aria-label={activities.length+' 个任务进行中'}><span className="session-state-dot"/></span>}
      <span className="workspace-group-count" aria-label={sessions.length+' 个会话'}>{sessions.length}</span>
     </button>
     {onCreate&&group.known&&<button type="button" className="workspace-new-session" aria-label={'在「'+workspace.name+'」新建对话'} title={'在「'+workspace.name+'」新建对话'} onClick={()=>onCreate(workspace.id)}><Plus size={15}/></button>}
     {onManage&&group.known&&<WorkspaceMenu workspace={workspace} onAction={onManage}/>}
    </div>
    <div id={regionId} className="workspace-group-sessions" hidden={!expanded}>
     {sessions.map(session=><React.Fragment key={session.id}>{renderSession(session)}</React.Fragment>)}
     {!sessions.length&&<p className="workspace-empty">{archived?'暂无归档会话':'暂无会话，点击 ＋ 新建'}</p>}
    </div>
   </section>;
  })}
 </nav>;
}
