import {readFileSync} from 'node:fs';
import type {Store} from './store.js';
/** Cross-engine file references survive deletion of their first owner. */
export function claudeFileReference(store:Store,path:string,excluding:ReadonlySet<string>=new Set()){
 const encoded=JSON.stringify(path).slice(1,-1);
 for(const table of ['claude_chat_uploads','claude_chat_messages','claude_chat_versions']){
  if(!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",table))continue;
  const rows=table.endsWith('uploads')?store.all<{session_id:string}>('SELECT session_id FROM '+table+' WHERE path=?',path):store.all<{session_id:string}>('SELECT session_id FROM '+table+' WHERE instr(data,?)>0 OR instr(data,?)>0',path,encoded);
  if(rows.some(r=>!excluding.has(r.session_id)))return true;
 }
 return false;
}
export function piFileReference(store:Store,path:string,excluding:ReadonlySet<string>=new Set()){
 if(store.all<{session_id:string}>('SELECT session_id FROM uploads WHERE path=?',path).some(r=>!excluding.has(r.session_id)))return true;
 const encoded=JSON.stringify(path).slice(1,-1);
 for(const s of store.all<{id:string;pi_path:string}>('SELECT id,pi_path FROM sessions')){
  if(excluding.has(s.id))continue;
  let raw='';try{raw=readFileSync(s.pi_path,'utf8');}catch(e:any){if(e.code!=='ENOENT')throw Error('reference_check_failed');}
  if(raw.includes(path)||raw.includes(encoded))return true;
 }
 return store.all<{session_id:string;payload:string}>('SELECT r.session_id,p.payload FROM native_run_payloads p JOIN runs r ON r.id=p.run_id').some(r=>!excluding.has(r.session_id)&&(r.payload.includes(path)||r.payload.includes(encoded)));
}
