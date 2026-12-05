import type {WorkspaceSelection} from '../shared/workspace-actions.js';
import React,{memo,useMemo} from 'react';
import type {Run,Session,Workspace} from '../shared/types.js';
import {activeStates} from '../shared/types.js';
import type {SessionAction} from '../shared/session-actions.js';
import {sidebarSessions,type SidebarGroup} from '../shared/sidebar-sessions.js';
import {SessionMenu} from './SessionActions.js';
import {SidebarRow} from './AppSidebar.js';
import {WorkspaceSessionTree} from './WorkspaceSessionTree.js';
const labels:Partial<Record<Run['state'],string>>={queued:'排队中',starting:'准备中',running:'执行中',retrying:'重试中',waiting_for_user:'待确认',cancelling:'停止中'};
export function sessionActivity(state?:Run['state']){
 if(!state||!activeStates.includes(state))return null;
 return {state,label:labels[state]!,tone:state==='waiting_for_user'||state==='retrying'?'attention':state==='queued'||state==='cancelling'?'quiet':'working'};
}
interface Props {sessions:Session[];groups?:SidebarGroup<Session>[];workspaces:Workspace[];runs:Run[];active:string;query:string;archived:boolean;onSelect:(id:string)=>void;onAction:(action:SessionAction,session:Session)=>void;onCreate?:(workspaceId:string)=>void;onManage?:(selection:WorkspaceSelection)=>void}
export const SessionList=memo(function SessionList({sessions,groups,workspaces,runs,active,query,archived,onSelect,onAction,onCreate,onManage}:Props){
 const activeRuns=useMemo(()=>{const found=new Map<string,Run>();for(const run of runs)if(activeStates.includes(run.state)&&!found.has(run.session_id))found.set(run.session_id,run);return found;},[runs]);
 const activity=(session:Session)=>sessionActivity(activeRuns.get(session.id)?.state);
 return <WorkspaceSessionTree engine="pi" groups={groups||sidebarSessions(sessions,workspaces,archived,query).groups} active={active} query={query} archived={archived} activity={activity} onCreate={onCreate} onManage={onManage} renderSession={session=><SidebarRow id={session.id} title={session.title} selected={session.id===active} activity={activity(session)} onSelect={()=>onSelect(session.id)}><SessionMenu session={session} running={!!activity(session)} onAction={onAction}/></SidebarRow>}/>;
});
