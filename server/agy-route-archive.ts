import {lstatSync,existsSync,mkdirSync,renameSync,readlinkSync,unlinkSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {Store} from './store.js';
import type {Config} from './config.js';
import type {AgyLegacyPrefixProof} from './agy-history-prefix.js';
const exec=promisify(execFile);
const exists=(p:string)=>{try{lstatSync(p);return true;}catch(e:any){if(e.code==='ENOENT')return false;throw e;}};
export const archiveFileIdentity=(p:string)=>{const s=lstatSync(p);return [s.dev,s.ino,s.mode,s.size,s.mtimeMs].join(':');};
interface Entry {path:string;saved:string;identity:string;}
interface Mount {path:string;target:string;}
export interface AgyRouteArchiveRecord {
 id:string;root:string;nativeIds:string[];account:string;sourceAccount:string|null;directory:string;proof?:AgyLegacyPrefixProof;unconfirmedController?:Record<string,unknown>;
 entries:Entry[];mounts:Mount[];createdAt:number;completedAt?:number;error?:string;
}
/** A reversible relocation of a proved old source-side fork, not deletion or
 * merging. Write-ahead receipts make cancellation/process loss recoverable.
 * Only exact files/links named by this receipt can be removed or restored. */
export class AgyRouteArchives {
 constructor(readonly config:Config,readonly store:Store){
  store.db.exec('CREATE TABLE IF NOT EXISTS agy_native_route_archives(id TEXT PRIMARY KEY,root_id TEXT NOT NULL,account_id TEXT NOT NULL,state TEXT NOT NULL,created_at INTEGER NOT NULL,data TEXT NOT NULL)');
 }
 async assertClosed(paths:string[]):Promise<void>{
  if(process.platform!=='darwin')throw Error('此平台尚未验证旧原生历史归档的进程占用检查');
  const files=paths.filter(existsSync);if(!files.length)return;
  try{const out=await exec('/usr/sbin/lsof',['-t','--',...files],{timeout:10000,maxBuffer:131072});if(out.stdout.trim())throw Error('旧原生历史仍被执行器打开，未归档或切换');}
  catch(e:any){if(e.code===1&&!String(e.stdout||'').trim())return;throw e;}
 }
 private save(record:AgyRouteArchiveRecord,state='prepared'){
  this.store.exec('UPDATE agy_native_route_archives SET state=?,data=? WHERE id=?',state,JSON.stringify(record),record.id);
 }
 begin(root:string,account:string,sourceAccount:string|null,proof:AgyLegacyPrefixProof,paths:string[],nativeIds:string[]=[root]):AgyRouteArchiveRecord{
  const id=randomUUID(),directory=join(this.config.dataDir,'backups','native-route-conflicts',root,account,id);
  mkdirSync(directory,{recursive:true,mode:0o700});if(realpathSync(directory)!==directory)throw Error('原生历史归档路径不规范');
  const record:AgyRouteArchiveRecord={id,root,nativeIds:[...new Set([root,...nativeIds])],account,sourceAccount,directory,proof,createdAt:Date.now(),entries:paths.map((path,index)=>({path,saved:join(directory,index+'-'+path.split('/').at(-1)),identity:archiveFileIdentity(path)})),mounts:[]};
  this.store.exec('INSERT INTO agy_native_route_archives VALUES(?,?,?,?,?,?)',id,root,account,'prepared',record.createdAt,JSON.stringify(record));
  return record;
 }
 move(record:AgyRouteArchiveRecord,check:()=>void){
  for(const e of record.entries){check();if(archiveFileIdentity(e.path)!==e.identity||exists(e.saved))throw Error('旧原生历史在归档前变化，未覆盖目标');renameSync(e.path,e.saved);}
 }
 beforeMount(record:AgyRouteArchiveRecord,path:string,target:string){record.mounts.push({path,target});this.save(record);}
 commit(record:AgyRouteArchiveRecord){record.completedAt=Date.now();this.save(record,'committed');}
 deferController(record:AgyRouteArchiveRecord,controller:Record<string,unknown>={}){record.unconfirmedController=controller;record.error='原生历史控制进程退出未确认；已保留归档和挂载';this.save(record,'recovery-required');}
 deferUnknownController(root:string,account:string,sourceAccount:string|null,controller:Record<string,unknown>){
  const id=randomUUID(),record:AgyRouteArchiveRecord={id,root,nativeIds:[...new Set([root,...typeof controller.nativeId==='string'?[controller.nativeId]:[]])],account,sourceAccount,directory:'',entries:[],mounts:[],createdAt:Date.now(),unconfirmedController:controller,error:'原生历史控制进程退出未确认；没有发送新任务'};
  this.store.exec('INSERT INTO agy_native_route_archives VALUES(?,?,?,?,?,?)',id,root,account,'recovery-required',record.createdAt,JSON.stringify(record));
 }
 async rollback(record:AgyRouteArchiveRecord):Promise<void>{
  try{
   if(record.unconfirmedController)throw Error('原生历史控制进程退出仍未确认；不能仅凭文件当前未占用自动恢复');
   const mounted=record.mounts.flatMap(m=>[m.path,m.target]).flatMap(p=>p.endsWith('.db')?[p,p+'-wal',p+'-shm']:[p]);
   await this.assertClosed([...record.entries.map(e=>e.path),...record.entries.map(e=>e.saved),...mounted]);
   for(const link of [...record.mounts].reverse()){
    if(!exists(link.path))continue;
    const st=lstatSync(link.path);
    if(st.isSymbolicLink()&&readlinkSync(link.path)===link.target){unlinkSync(link.path);continue;}
    const original=record.entries.find(e=>e.path===link.path);
    if(original&&!exists(original.saved)&&archiveFileIdentity(original.path)===original.identity)continue;
    throw Error('恢复路径出现新的独立数据，已保留归档等待核对');
   }
   for(const e of [...record.entries].reverse()){
    if(exists(e.saved)){
     if(archiveFileIdentity(e.saved)!==e.identity)throw Error('旧历史归档原件发生变化，已保留现场等待核对');
     if(exists(e.path))throw Error('旧历史恢复路径已被占用，已保留两个版本');
     renameSync(e.saved,e.path);
    }else if(!exists(e.path)||archiveFileIdentity(e.path)!==e.identity)throw Error('旧历史归档恢复尚未确认');
   }
   record.completedAt=Date.now();delete record.error;this.save(record,'rolled-back');
  }catch(error){
   record.error=error instanceof Error?error.message:'旧历史归档恢复未确认';this.save(record,'recovery-required');throw Error('旧历史归档恢复未确认，已保留全部数据；请核对后继续');
  }
 }
 pending(nativeId:string):AgyRouteArchiveRecord[]{
  const members=new Set([nativeId,...this.store.all<{native_id:string}>('SELECT native_id FROM agy_native_data_mounts WHERE root_id=?',nativeId).map(row=>row.native_id)]);
  return this.store.all<{data:string}>("SELECT data FROM agy_native_route_archives WHERE state IN ('prepared','recovery-required') ORDER BY created_at").map(row=>JSON.parse(row.data) as AgyRouteArchiveRecord).filter(record=>[record.root,...record.nativeIds||[]].some(id=>members.has(id))||record.mounts.some(m=>[...members].some(id=>m.path.endsWith('/'+id+'.db'))));
 }
 assertMutable(nativeId:string){if(this.pending(nativeId).length)throw Error('原生历史归档恢复待核对；请先准备账号续接，未发送任务');}
 async recoverNative(nativeId:string){for(const record of this.pending(nativeId))await this.rollback(record);}
 async recover(root:string,account:string):Promise<void>{
  for(const row of this.store.all<{data:string}>("SELECT data FROM agy_native_route_archives WHERE root_id=? AND account_id=? AND state IN ('prepared','recovery-required') ORDER BY created_at",root,account))await this.rollback(JSON.parse(row.data));
 }
}
