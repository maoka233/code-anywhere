import {clearSessionLocalState} from './session-client.js';
import {readWorkspaceFolds} from '../shared/sidebar-sessions.js';
export interface RemovedWorkspace {id:string;piSessionIds:string[];claudeSessionIds:string[];agySessionIds?:string[]}
/** Remove only this workspace's local UI data; never clear all local storage. */
export function clearWorkspaceLocalState(storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>,removed:RemovedWorkspace){
 for(const id of removed.piSessionIds)clearSessionLocalState(storage,id);
 for(const id of removed.claudeSessionIds){
  for(const prefix of ['pa.chat.draft.','pa.chat.outbox.','pa.chat.settings.pending.','pa.chat.attachments.','pa.claude.attachments.','pa.claude.history.pending.'])storage.removeItem(prefix+id);
  if(storage.getItem('pa.chat.active')===id)storage.removeItem('pa.chat.active');
 }
 if(storage.getItem('pa.chat.workspace')===removed.id)storage.removeItem('pa.chat.workspace');
 for(const id of removed.agySessionIds||[]){for(const prefix of ['pa.agy.draft.','pa.agy.outbox.','pa.agy.attachments.','pa.agy.control.pending.'])storage.removeItem(prefix+id);if(storage.getItem('pa.agy.active')===id)storage.removeItem('pa.agy.active');}
 for(const engine of ['pi','claude','agy']){const key='pa.workspaceFolds.v1.'+engine,folds=readWorkspaceFolds(storage.getItem(key));delete folds[removed.id];storage.setItem(key,JSON.stringify(folds));}
}
