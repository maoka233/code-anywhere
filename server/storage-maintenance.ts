import {readdirSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomicJson,type Config} from './config.js';
import type {Store} from './store.js';
import {ownedCandidate,stillReferenced,enqueueOwnedFiles,cleanQueuedFiles,type ManagedCandidate} from './managed-file-cleanup.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const graceMs=24*60*60*1000;
export interface OrphanPlan {files:ManagedCandidate[];sharedFiles:number;unknownFiles:number;deferred:boolean}
/** Only previously confirmed deleted session UUIDs, plus aged unattached
 * application upload copies. An unindexed native branch is NOT proof of deletion.
 * No workspace traversal, source-file deletion, symlink following or model call.
 */
export function orphanPlan(config:Config,store:Store,now=Date.now()):OrphanPlan {
 const out:OrphanPlan={files:[],sharedFiles:0,unknownFiles:0,deferred:false};
 if(store.one("SELECT id FROM runs WHERE state IN ('queued','starting','running','retrying','waiting_for_user','cancelling') LIMIT 1")){out.deferred=true;return out;}
 const deleted=new Set(store.all<{id:string}>('SELECT id FROM deleted_sessions').map(r=>r.id));
 const root=join(config.dataDir,'sessions');
 for(const item of readdirSync(root,{withFileTypes:true})){
  if(!item.isFile()||!item.name.endsWith('.jsonl'))continue;
  const id=item.name.slice(0,-6),path=join(root,item.name);
  if(!uuid.test(id)||!deleted.has(id)){if(!store.one('SELECT id FROM sessions WHERE pi_path=?',path))out.unknownFiles++;continue;}
  if(stillReferenced(store,path,'native')){out.sharedFiles++;continue;}
  const c=ownedCandidate(config,path,'native',id);if(c)out.files.push(c);
  if(out.files.length>=128)break;
 }
 if(out.files.length>=128)return out;
 const uploads=join(config.dataDir,'uploads');
 if(lstatSync(uploads).isSymbolicLink())throw Error('Managed uploads root is a symlink');
 let inspected=0;
 for(const dir of readdirSync(uploads,{withFileTypes:true})){
  if(!dir.isDirectory()||!uuid.test(dir.name))continue;
  for(const item of readdirSync(join(uploads,dir.name),{withFileTypes:true})){
   if(++inspected>2000)return out;if(!item.isFile())continue;
   const path=join(uploads,dir.name,item.name),st=lstatSync(path);
   if(now-st.mtimeMs<graceMs||store.one('SELECT id FROM uploads WHERE path=?',path))continue;
   if(stillReferenced(store,path,'upload')){out.sharedFiles++;continue;}
   const c=ownedCandidate(config,path,'upload','orphan-upload-sweep');if(c)out.files.push(c);
   if(out.files.length>=128)return out;
  }
 }
 return out;
}
export function applyOrphanPlan(config:Config,store:Store,plan:OrphanPlan){
 if(plan.deferred)return {queuedFiles:0,removedFiles:0,removedBytes:0,deferred:true};
 // Re-read references and file identities immediately before durable admission.
 const approved:ManagedCandidate[]=[];const sweepId='storage-sweep-'+randomUUID();
 for(const f of plan.files){if(stillReferenced(store,f.path,f.kind))continue;const now=ownedCandidate(config,f.path,f.kind,f.owner);if(!now||now.fingerprint!==f.fingerprint)continue;approved.push({...now,owner:f.owner==='orphan-upload-sweep'?sweepId:f.owner});}
 store.transaction(()=>{
  if(approved.some(f=>f.owner===sweepId))store.exec('INSERT INTO deleted_sessions VALUES(?,?,?,?)',sweepId,randomUUID(),Date.now(),0);
  for(const f of approved)enqueueOwnedFiles(store,f.owner,[f]);
 });
 const cleaned=cleanQueuedFiles(config,store,undefined,128);
 return {queuedFiles:approved.length,...cleaned};
}
export function maintainStorage(config:Config,store:Store){const plan=orphanPlan(config,store);const result={at:new Date().toISOString(),...applyOrphanPlan(config,store,plan),unknownNativeFiles:plan.unknownFiles};if(!result.deferred)atomicJson(join(config.dataDir,'storage-maintenance.json'),result);return result;}
