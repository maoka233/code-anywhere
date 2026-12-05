import {getSessionMessages} from '@anthropic-ai/claude-agent-sdk';
import type {ClaudeChats} from './claude-chat.js';
import {ClaudeEventProjector} from './claude-chat-events.js';
import {applyChatPatch,emptyClaudeMetadata,type ChatSnapshot} from '../shared/claude-chat.js';
/** One-way migration of already stopped legacy records; no PTY and no agent execution.
 * Raw native history remains authoritative and is never edited or removed. */
export async function importRetiredClaudeHistory(service:ClaudeChats){
 const store=service.store;if(!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='claude_terminals'"))return [];
 const results:{id:string;status:string;messages?:number}[]=[];
 for(const old of store.all<any>('SELECT * FROM claude_terminals')){
  if(store.one('SELECT id FROM deleted_claude_chats WHERE id=? OR native_id=?',old.id,old.native_id))continue;
  if(store.one('SELECT id FROM claude_chats WHERE id=? OR native_id=?',old.id,old.native_id))continue;
  if(old.state!=='exited'){results.push({id:old.id,status:'not-stopped'});continue;}
  const workspace=store.workspace(old.workspace_id);if(!workspace)continue;
  const profile=service.connections.list().find(p=>p.id===old.profile_id)?.id||service.connections.defaultId();
  if(!profile){results.push({id:old.id,status:'needs-profile'});continue;}
  try{
   const history=await getSessionMessages(old.native_id,{dir:workspace.path});
   let view={messages:[],approvals:[],tasks:[],metadata:emptyClaudeMetadata()} as unknown as ChatSnapshot;
   const projector=new ClaudeEventProjector('import:'+old.id,patch=>{view=applyChatPatch(view,patch);});
   for(const record of history){
    const value:any=record;
    if(value.type==='user'){
     const content=value.message?.content;
     const parts=typeof content==='string'?[{type:'text' as const,text:content}]:(content||[]).filter((b:any)=>b.type==='text').map((b:any)=>({type:'text' as const,text:b.text}));
     if(parts.length)view=applyChatPatch(view,{type:'message',message:{id:'user:'+value.uuid,runId:'import',role:'user',at:old.created_at,blocks:parts}});
    }
    projector.consume(record);
   }
   store.transaction(()=>{
    service.create({id:old.id,workspace_id:old.workspace_id,profile_id:profile,title:old.title});
    store.exec('UPDATE claude_chats SET native_id=?,archived=1,created_at=?,updated_at=? WHERE id=?',old.native_id,old.created_at,old.updated_at,old.id);
    for(let i=0;i<view.messages.length;i++){const m={...view.messages[i],id:'retired:'+old.id+':'+i,at:old.created_at+i,live:false,timestampKnown:false,finishedAt:undefined,timeSource:undefined};store.exec('INSERT OR IGNORE INTO claude_chat_messages VALUES(?,?,?,?,?)',m.id,old.id,'import',m.at,JSON.stringify(m));}
   });results.push({id:old.id,status:'archived',messages:view.messages.length});
  }catch{results.push({id:old.id,status:'history-read-pending'});}
 }
 return results;
}
