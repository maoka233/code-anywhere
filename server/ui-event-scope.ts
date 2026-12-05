import type {Store} from './store.js';
import type {WireEvent} from '../shared/types.js';

export type UiEventEngine='pi'|'agy';
const common=new Set(['workspace_deleted','workspaces_changed','config_changed']);
/** Keep the legacy unscoped endpoint. Filter both replay and live delivery so
 * one engine does not download another engine's token stream or quota updates. */
export function matchesUiEngine(type:string,engine?:UiEventEngine):boolean {
 if(!engine)return true;
 return engine==='pi'?!type.startsWith('agy_')&&!type.startsWith('claude_'):type.startsWith('agy_')||common.has(type);
}
export function uiEventBacklog(store:Store,after:number,limit:number,engine?:UiEventEngine):WireEvent[] {
 if(!engine)return store.events(after,limit);
 // GLOB treats the underscore literally; filtering precedes LIMIT.
 const condition=engine==='pi'
  ?"type NOT GLOB 'agy_*' AND type NOT GLOB 'claude_*'"
  :"(type GLOB 'agy_*' OR type IN ('workspace_deleted','workspaces_changed','config_changed'))";
 return store.all<any>('SELECT * FROM events WHERE seq>? AND '+condition+' ORDER BY seq LIMIT ?',after,limit)
  .map(row=>({...row,data:JSON.parse(row.data)}));
}
