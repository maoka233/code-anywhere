export interface SidebarSession {
 id:string;workspace_id:string;title:string;archived:number|boolean;updated_at?:number;
}
export interface SidebarWorkspace {id:string;name:string;path:string;created_at?:number}
export interface SidebarGroup<T extends SidebarSession> {workspace:SidebarWorkspace;sessions:T[];known:boolean}
/** Global per-engine catalogue. Selection and collapsed state are deliberately
 * not inputs: they must never hide another project's conversations or counts.
 * Name/path searches include the workspace's conversations; title searches
 * include matching conversations wherever they live. Original rows stay intact.
 */
export function sidebarSessions<T extends SidebarSession>(rows:readonly T[],workspaces:readonly SidebarWorkspace[],archived:boolean,query=''):{sessions:T[];counts:{active:number;archived:number};groups:SidebarGroup<T>[]} {
 const latest=new Map<string,T>();
 for(const row of rows){const old=latest.get(row.id);if(!old||(row.updated_at??0)>=(old.updated_at??0))latest.set(row.id,row);}
 const spaces=new Map(workspaces.map(w=>[w.id,w]));
 // A deleted/missing workspace must not make an existing conversation vanish.
 for(const row of latest.values())if(!spaces.has(row.workspace_id))spaces.set(row.workspace_id,{id:row.workspace_id,name:'未找到的工作区',path:''});
 const needle=query.trim().toLocaleLowerCase();
 const spaceMatch=(w:SidebarWorkspace)=>(w.name+' '+w.path).toLocaleLowerCase().includes(needle);
 const matched=[...latest.values()].filter(row=>!needle||row.title.toLocaleLowerCase().includes(needle)||spaceMatch(spaces.get(row.workspace_id)!));
 const counts={active:0,archived:0};for(const row of matched)counts[row.archived?'archived':'active']++;
 const sessions=matched.filter(row=>!!row.archived===archived).sort((a,b)=>(b.updated_at??0)-(a.updated_at??0)||a.id.localeCompare(b.id));
 const groups:SidebarGroup<T>[]=[...spaces.values()].map(workspace=>({workspace,sessions:sessions.filter(row=>row.workspace_id===workspace.id),known:workspaces.some(w=>w.id===workspace.id)}))
  .filter(group=>needle?group.sessions.length>0||spaceMatch(group.workspace):!archived||group.sessions.length>0);
 // Keep the saved workspace order within each tier, rather than jumping on
 // every token/activity update. Empty projects remain reachable for creation.
 groups.sort((a,b)=>Number(b.sessions.length>0)-Number(a.sessions.length>0));
 return {sessions,counts,groups};
}
export function readWorkspaceFolds(raw:string|null):Record<string,boolean>{
 try{const value=JSON.parse(raw||'{}');if(!value||typeof value!=='object'||Array.isArray(value))return {};return Object.fromEntries(Object.entries(value).filter(([id,v])=>id.length<=256&&typeof v==='boolean').slice(0,2000)) as Record<string,boolean>;}catch{return {};}
}
