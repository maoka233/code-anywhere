import type {Store} from './store.js';
export interface NativeWorkspaceOwner {session_id:string;path:string;}
export function agySessionPaths(store:Store,id:string):string[]{
 const root=store.one<{path:string}>('SELECT w.path FROM agy_chats s JOIN workspaces w ON w.id=s.workspace_id WHERE s.id=?',id);
 if(!root)return [];
 if(!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='agy_chat_settings'"))return [root.path];
 const row=store.one<{data:string}>('SELECT data FROM agy_chat_settings WHERE session_id=?',id);
 const value=row?JSON.parse(row.data):{};
 return [...new Set([root.path,...(Array.isArray(value.directories)?value.directories.filter((p:any)=>typeof p==='string'):[])])] as string[];
}
/** Background ownership remains relevant to file undo and workspace mutations;
 * it does not serialize independent ordinary conversations in that directory. */
export function nativeBackgroundPaths(store:Store,engine:'agy'|'claude'):NativeWorkspaceOwner[]{
 const table=engine+'_chat_meta';
 if(!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",table))return [];
 return store.all<NativeWorkspaceOwner & {data:string;tasks:string}>(`SELECT m.session_id,w.path,m.data,m.tasks FROM ${table} m JOIN ${engine}_chats s ON s.id=m.session_id JOIN workspaces w ON w.id=s.workspace_id`)
  .filter(row=>{try{const tasks=JSON.parse(row.tasks),meta=JSON.parse(row.data);return !(engine==='agy'&&meta.fullyIdle===true)&&tasks.some((t:any)=>t.state==='running'||engine==='agy'&&t.state==='observed');}catch{return true;}})
  .flatMap(({session_id,path})=>engine==='agy'?agySessionPaths(store,session_id).map(path=>({session_id,path})):[{session_id,path}]);
}
/** Unresolved native undo may still be changing project files after a lost
 * receipt. Ordinary sends must respect this durable mutation barrier. */
export function agyExclusivePaths(store:Store):NativeWorkspaceOwner[]{
 if(!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='agy_native_undo_ops'"))return [];
 return store.all<{session_id:string}>("SELECT DISTINCT session_id FROM agy_native_undo_ops WHERE state IN ('prepared','dispatched','uncertain')")
  .flatMap(({session_id})=>agySessionPaths(store,session_id).map(path=>({session_id,path})));
}
export function agyBusyPaths(store:Store):NativeWorkspaceOwner[]{
 if(!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='agy_chat_runs'"))return [];
 const active=store.all<{session_id:string}>("SELECT DISTINCT session_id FROM agy_chat_runs WHERE state IN ('starting','running','waiting','stopping')");
 const pending=store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='agy_native_undo_ops'")?store.all<{session_id:string}>("SELECT DISTINCT session_id FROM agy_native_undo_ops WHERE state IN ('prepared','dispatched','uncertain')"):[];
 return [...[...active,...pending].flatMap(({session_id})=>agySessionPaths(store,session_id).map(path=>({session_id,path}))),...nativeBackgroundPaths(store,'agy')];
}
