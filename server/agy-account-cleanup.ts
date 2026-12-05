import {lstatSync,rmSync} from 'node:fs';import {join} from 'node:path';import type {Store} from './store.js';
import {defaultAccountLabels} from './agy-account-identity.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A missing credential is not evidence of a failed login: imported, revoked,
 * successful and explicitly named accounts must never be automatically removed. */
export function hasCredentialMaterial(home:string):boolean {
 for(const p of [home,join(home,'.gemini')]){try{const s=lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())return true;}catch(e:any){if(e.code!=='ENOENT')return true;}}
 for(const name of ['jetski-standalone-oauth-token','oauth_creds.json','google_accounts.json','auth.json']){
  try{lstatSync(join(home,'.gemini',name));return true;}catch(e:any){if(e.code!=='ENOENT')return true;}
 }
 return false;
}
export function cleanLegacyFailedAccounts(store:Store,root:string,now=Date.now()):string[]{
 const exists=(table:string)=>!!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",table);
 store.db.exec('CREATE TABLE IF NOT EXISTS agy_account_cleanup(id TEXT PRIMARY KEY,reason TEXT NOT NULL,cleaned_at INTEGER NOT NULL)');
 const removed:string[]=[];
 for(const a of store.all<{id:string;label:string;email:string|null;tier:string|null;priority:number;state:string;data:string;updated_at:number}>('SELECT id,label,email,tier,priority,state,data,updated_at FROM agy_accounts')){
  if(!uuid.test(a.id)||a.state!=='error'||!defaultAccountLabels.has(a.label)||a.email||a.tier||a.priority!==100||a.updated_at>now-120000)continue;
  let data:any,obs:any;try{data=JSON.parse(a.data||'{}');obs=exists('agy_account_observations')?JSON.parse(store.one<{data:string}>('SELECT data FROM agy_account_observations WHERE account_id=?',a.id)?.data||'{}'):{};}catch{continue;}
  if(!data||Object.keys(data).some(k=>k!=='error')||typeof data.error!=='string'||!/(?:登录未完成|登录.*过期|登录.*取消|未取得.*登录链接|authentication required|not logged|please sign in)/i.test(data.error))continue;
  if(obs.lastSuccessAt||obs.models?.length||obs.modelsUpdatedAt||store.one('SELECT account_id FROM agy_account_quota WHERE account_id=?',a.id))continue;
  // Any newer OAuth receipt owns its staging files and independently controls
  // cleanup. Any native session/reference also blocks this legacy-only migration.
  if(exists('agy_oauth_logins')&&store.one('SELECT id FROM agy_oauth_logins WHERE account_id=?',a.id))continue;
  if(exists('agy_chats')&&store.one('SELECT id FROM agy_chats WHERE account_id=?',a.id))continue;
  if(exists('agy_chat_meta')){const columns=store.all<{name:string}>('PRAGMA table_info(agy_chat_meta)').map(c=>c.name);let referenced=false;for(const field of ['metadata','data'])if(columns.includes(field)&&store.one(`SELECT 1 FROM agy_chat_meta WHERE ${field} LIKE ?`,'%'+a.id+'%'))referenced=true;if(referenced)continue;}
  const home=join(root,a.id);if(hasCredentialMaterial(home))continue;
  try{rmSync(home,{recursive:true,force:true});}catch{continue;}
  store.transaction(()=>{if(exists('agy_account_observations'))store.exec('DELETE FROM agy_account_observations WHERE account_id=?',a.id);store.exec('DELETE FROM agy_accounts WHERE id=?',a.id);store.exec('INSERT OR IGNORE INTO agy_account_cleanup VALUES(?,?,?)',a.id,'legacy-unsaved-oauth-placeholder',now);});removed.push(a.id);
 }
 return removed;
}
