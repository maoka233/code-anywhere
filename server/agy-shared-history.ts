import {lstatSync,realpathSync,mkdirSync,symlinkSync,readlinkSync,unlinkSync,existsSync,cpSync,chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {homedir} from 'node:os';
import {DatabaseSync,backup} from 'node:sqlite';
import type {Config} from './config.js';import type {Store} from './store.js';
import {NativeAgyHistoryClient,type NativeAgyHistoryFactory,type NativeAgyTrajectory} from './agy-native-history.js';
import {transferNativeAgyConversation,type AgyNativeTransferRequest,type AgyNativeTransferResult} from './agy-native-transfer.js';
import type {AgyNativeOwners} from './agy-native-owners.js';
import {agyLegacyForkPrefix,type AgyLegacyPrefixProof} from './agy-history-prefix.js';
import {AgyRouteArchives,archiveFileIdentity,type AgyRouteArchiveRecord} from './agy-route-archive.js';
const KINDS=['conversations','brain','annotations','annotations-pbtxt'] as const;
const unknownController=(error:any)=>error?.code==='AGY_HISTORY_EXIT_UNCONFIRMED'||error instanceof Error&&/历史控制.*退出.*未确认/.test(error.message);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const exists=(p:string)=>{try{lstatSync(p);return true;}catch(e:any){if(e.code==='ENOENT')return false;throw e;}};
function directory(p:string,create=false){if(create)mkdirSync(p,{recursive:true,mode:0o700});const s=lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||realpathSync(p)!==resolve(p))throw Error('原生历史目录不是受信任的本地目录');}
/** Only explicit native invokeSubagent receipts are edges. Metadata ancestry,
 * user text, file paths and messages mentioning IDs cannot introduce a member. */
export function nativeSubagents(t:NativeAgyTrajectory):string[]{
 const found=new Set<string>();
 for(const step of t.steps){if(!step.invokeSubagent)continue;const results=step.invokeSubagent.results;if(results===undefined)continue;if(!Array.isArray(results))throw Error('原生子代理回执结构未识别，未迁移历史');
  for(const result of results){const id=result?.conversationId;if(id===undefined)continue;if(typeof id!=='string'||!UUID.test(id)||id===t.id)throw Error('原生子代理编号无效，未迁移历史');found.add(id);}}
 return [...found];
}
interface Member {id:string;owner:string|null;home:string;trajectory:NativeAgyTrajectory;}
interface Link {path:string;target:string;created:boolean;}
export class AgyHistoryConflictError extends Error {
 readonly code='AGY_HISTORY_CONFLICT';
 constructor(readonly accountId:string|null){super('目标账号已有不同的原生历史，未覆盖或切换');this.name='AgyHistoryConflictError';}
}
export interface SharedHistoryResult extends AgyNativeTransferResult {continuity:'same-history';members:Array<{id:string;owner:string|null;steps:number;fingerprint:string}>;}
/** A same-machine, data-only mount of a verified native conversation graph.
 * The original native IDs and canonical SQLite/WAL names stay unchanged.
 * Credentials, config, global stores and project files are NEVER linked/copied.
 * All paths are app-account UUIDs and native receipt UUIDs. Existing destination
 * entries are never replaced. Callers must hold the session/workspace lease. */
export class AgySharedHistory {
 native:NativeAgyHistoryFactory=c=>NativeAgyHistoryClient.open(c);
 snapshotNative=(c:Parameters<NativeAgyHistoryFactory>[0])=>NativeAgyHistoryClient.readSnapshot(c);
 readonly archives:AgyRouteArchives;
 constructor(readonly config:Config,readonly store:Store,readonly owners:AgyNativeOwners){
  this.archives=new AgyRouteArchives(config,store);
  store.db.exec(`CREATE TABLE IF NOT EXISTS agy_native_data_mounts(root_id TEXT NOT NULL,native_id TEXT NOT NULL,account_id TEXT NOT NULL,source_account TEXT,kind TEXT NOT NULL,canonical_path TEXT NOT NULL,PRIMARY KEY(root_id,native_id,account_id,kind));`);
 }
 isShared(id:string){return !!this.store.one('SELECT root_id FROM agy_native_data_mounts WHERE root_id=? LIMIT 1',id);}
 private home(account:string|null){if(account===null)return homedir();if(!UUID.test(account))throw Error('原生历史账号编号不合法');return join(this.config.dataDir,'agy-accounts',account);}
 private account(home:string):string|null {if(resolve(home)===resolve(homedir()))return null;const name=relative(join(this.config.dataDir,'agy-accounts'),resolve(home));if(!UUID.test(name))throw Error('原生历史账号目录不属于应用');return name;}
 private path(home:string,kind:string,id:string,create=false){
  if(!UUID.test(id)||!KINDS.includes(kind as any))throw Error('无效的原生历史挂载项');
  const folder=kind==='annotations-pbtxt'?'annotations':kind,name=kind==='conversations'?id+'.db':kind==='annotations-pbtxt'?id+'.pbtxt':id;
  directory(home);let p=home;for(const part of ['.gemini','antigravity-cli',folder]){p=join(p,part);if(create)directory(p,true);else if(exists(p))directory(p);else return join(home,'.gemini','antigravity-cli',folder,name);}return join(p,name);
 }
 /** Only an app-recorded source-side fork may be reconciled. Unknown same-ID
  * files, another canonical owner, and divergent child graphs remain conflicts. */
 private legacyOrigin(root:string,target:string,sourceHome:string){
  const known=this.owners.lookup(root);
  return !!known&&known.account_id!==target&&known.account_id===this.account(sourceHome)&&!!this.store.one('SELECT id FROM agy_native_lineage WHERE to_native=? AND from_account=? AND to_account IS ? LIMIT 1',root,target,known.account_id);
 }
 private legacyPaths(home:string,id:string){
  const database=this.path(home,'conversations',id),paths=[database,database+'-wal',database+'-shm',...KINDS.filter(k=>k!=='conversations').map(k=>this.path(home,k,id))].filter(exists);
  for(const p of paths){const s=lstatSync(p);if(s.isSymbolicLink()||!s.isFile()&&!s.isDirectory())throw Error('旧原生分支包含不明挂载，未自动归档');}
  return paths;
 }
 private async legacySnapshot(home:string,id:string,cwd:string){
  const temporary=mkdtempSync(join(this.config.dataDir,'agy-history-snapshot-'));chmodSync(temporary,0o700);
  const native=join(temporary,'.gemini','antigravity-cli');mkdirSync(join(native,'conversations'),{recursive:true,mode:0o700});
  writeFileSync(join(native,'settings.json'),JSON.stringify({modelProvider:'gemini',enableTelemetry:false}),{mode:0o600});
  let cleanup=true;
  try{
   // lsof + before/after identities guard the source while its database and
   // sidecars are copied. SQLite opens only the private copy, so rebuilding a
   // missing SHM file or migrating storage cannot change the old account.
   const original=this.path(home,'conversations',id),raw=join(temporary,'source.db');
   for(const suffix of ['', '-wal', '-shm'])if(exists(original+suffix))cpSync(original+suffix,raw+suffix,{errorOnExist:true,force:false,dereference:false});
   const source=new DatabaseSync(raw,{readOnly:true});try{await backup(source,join(native,'conversations',id+'.db'));}finally{source.close();}
   return await this.snapshotNative({config:this.config,home:temporary,cwd,nativeId:id});
  }catch(error){if(error instanceof Error&&/退出.*未确认|退出仍未确认/.test(error.message))cleanup=false;throw error;}
  finally{if(cleanup)rmSync(temporary,{recursive:true,force:true});}
 }

 canUse(id:string,account:string|null):boolean {
  if(this.archives.pending(id).length)return false;
  const owner=this.owners.lookup(id);if(!owner)return false;if(owner.account_id===account)return true;if(!account)return false;
  const row=this.store.one<{canonical_path:string}>('SELECT canonical_path FROM agy_native_data_mounts WHERE native_id=? AND account_id=? AND kind=\'conversations\' LIMIT 1',id,account);if(!row)return false;
  try{const p=this.path(this.home(account),'conversations',id),source=this.path(this.home(owner.account_id),'conversations',id);return row.canonical_path===source&&lstatSync(p).isSymbolicLink()&&readlinkSync(p)===source&&realpathSync(p)===source;}catch{return false;}
 }
 private async read(home:string,id:string,cwd:string){const c=await this.native({config:this.config,home,cwd,nativeId:id});try{return await c.read(id);}finally{await c.close();}}
 /** Previously committed data mounts retain native-receipt membership when
  * native compaction clears an invokeSubagent payload. They introduce no new
  * guessed edge: every recorded member must still have a canonical owner,
  * matching source path and a conversation registration before it is read. */
 registeredMembers(root:string):string[]{
  const rows=this.store.all<{native_id:string;account_id:string;source_account:string|null;kind:string;canonical_path:string}>('SELECT native_id,account_id,source_account,kind,canonical_path FROM agy_native_data_mounts WHERE root_id=?',root);
  const found=new Set<string>(),databases=new Set<string>();
  for(const row of rows){
   const known=this.owners.lookup(row.native_id);
   if(!UUID.test(row.native_id)||!UUID.test(row.account_id)||!known||known.account_id!==row.source_account||!KINDS.includes(row.kind as any)||row.canonical_path!==this.path(this.home(known.account_id),row.kind,row.native_id))throw Error('已登记的原生历史成员归属或路径不一致，未切换账号');
   found.add(row.native_id);if(row.kind==='conversations')databases.add(row.native_id);
  }
  for(const id of found)if(!databases.has(id))throw Error('已登记的原生历史成员缺少完整会话记录，未切换账号');
  return [...found].filter(id=>id!==root);
 }
 async graph(root:string,sourceHome:string,cwd:string,check:()=>void=()=>{}):Promise<Member[]>{
  const deadline=Date.now()+120000;
  const queue=[{id:root,parent:this.account(sourceHome),depth:0}],seen=new Set<string>(),out:Member[]=[];
  while(queue.length){check();if(Date.now()>deadline)throw Error('原生子代理历史核对超时，未发送消息');const next=queue.shift()!;if(seen.has(next.id))continue;if(seen.size>=64||next.depth>8)throw Error('原生子代理历史过多，未切换账号');seen.add(next.id);
   const known=this.owners.lookup(next.id),owner=known?known.account_id:next.parent,home=this.home(owner),file=this.path(home,'conversations',next.id);const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>256*1024*1024)throw Error('原生历史缺少受信任的独立存储');
   const trajectory=await this.read(home,next.id,cwd);if(trajectory.status!=='CASCADE_RUN_STATUS_IDLE')throw Error('主会话或子代理仍在执行，未切换账号');
   out.push({id:next.id,owner,home,trajectory});for(const child of new Set([...nativeSubagents(trajectory),...this.registeredMembers(next.id)]))queue.push({id:child,parent:owner,depth:next.depth+1});
  }
  return out;
 }
 private async saveBackup(member:Member,root:string){
  const dir=join(this.config.dataDir,'backups','native-shared-history',root,member.trajectory.fingerprint);directory(this.config.dataDir);mkdirSync(dir,{recursive:true,mode:0o700});const file=join(dir,member.id+'.sqlite');if(exists(file))return;
  const source=new DatabaseSync(this.path(member.home,'conversations',member.id),{readOnly:true});try{await backup(source,file);chmodSync(file,0o600);}finally{source.close();}
  for(const kind of KINDS.filter(k=>k!=='conversations')){const from=this.path(member.home,kind,member.id);if(exists(from)){if(lstatSync(from).isSymbolicLink())throw Error('原生附属历史不是规范目录');cpSync(from,join(dir,kind+'-'+member.id),{recursive:true,dereference:false,errorOnExist:true,force:false});}}
 }
 async transfer(request:AgyNativeTransferRequest):Promise<AgyNativeTransferResult>{
  const {nativeId,sourceHome,targetHome,cwd}=request;const end=Date.now()+180000,check=()=>{if(request.isCancelled?.())throw Error('账号切换已取消，未发送消息');if(Date.now()>end)throw Error('原生历史核对超时，未发送消息');};check();const targetAccount=this.account(targetHome);if(!targetAccount)return transferNativeAgyConversation(request,this.native);
  await this.archives.recoverNative(nativeId);check();
  const rootSource=this.path(sourceHome,'conversations',nativeId),rootTarget=this.path(targetHome,'conversations',nativeId);
  const conflict=rootTarget!==rootSource&&exists(rootTarget)&&(!lstatSync(rootTarget).isSymbolicLink()||readlinkSync(rootTarget)!==rootSource||realpathSync(rootTarget)!==rootSource);
  const legacy=conflict&&lstatSync(rootTarget).isFile()&&!lstatSync(rootTarget).isSymbolicLink()&&this.legacyOrigin(nativeId,targetAccount,sourceHome);
  if(this.isShared(nativeId)&&conflict&&!legacy)throw new AgyHistoryConflictError(targetAccount);
  let first:NativeAgyTrajectory,members:Member[];
  try{
   first=await this.read(sourceHome,nativeId,cwd);
   if(!this.isShared(nativeId)&&nativeSubagents(first).length===0)return await transferNativeAgyConversation(request,this.native);
   if(conflict&&!legacy)throw new AgyHistoryConflictError(targetAccount);
   members=await this.graph(nativeId,sourceHome,cwd,check);
  }catch(error:any){if(unknownController(error)&&!error?.controller?.snapshotOnly)this.archives.deferUnknownController(nativeId,targetAccount,this.account(sourceHome),error.controller||{});throw error;}
  const links:Link[]=[],registrations:any[]=[];
  if(members[0].trajectory.fingerprint!==first.fingerprint)throw Error('原生历史在读取期间变化，未切换账号');
  let archive:AgyRouteArchiveRecord|undefined,legacyProof:AgyLegacyPrefixProof|undefined,legacyFiles:string[]=[],identities:string[]=[];
  try{
   if(legacy){
    legacyFiles=this.legacyPaths(targetHome,nativeId);await this.archives.assertClosed(legacyFiles);check();
    identities=legacyFiles.map(archiveFileIdentity);
    // The CLI may migrate/prune a history while opening it. Read a private
    // online-backup snapshot so even a rejected old branch remains untouched.
    const old=await this.legacySnapshot(targetHome,nativeId,cwd);check();
    legacyProof=agyLegacyForkPrefix(old,first);
    if(!legacyProof||nativeSubagents(old).length)throw new AgyHistoryConflictError(targetAccount);
    if(JSON.stringify(this.legacyPaths(targetHome,nativeId))!==JSON.stringify(legacyFiles)||legacyFiles.some((p,i)=>archiveFileIdentity(p)!==identities[i]))throw Error('旧原生历史在核对期间变化，未归档');
   }
   // Preflight every destination before moving even the proved legacy root.
   for(const member of members)for(const kind of KINDS){
    const source=this.path(member.home,kind,member.id),destination=this.path(targetHome,kind,member.id);
    if(!exists(source)){if(destination!==source&&exists(destination)&&!(legacy&&member.id===nativeId&&legacyFiles.includes(destination)))throw new AgyHistoryConflictError(targetAccount);continue;}
    if(destination===source||!exists(destination))continue;
    if(lstatSync(destination).isSymbolicLink()&&readlinkSync(destination)===source&&realpathSync(destination)===source)continue;
    if(legacy&&member.id===nativeId&&legacyFiles.includes(destination))continue;
    throw new AgyHistoryConflictError(targetAccount);
   }
   for(const member of members){check();await this.saveBackup(member,nativeId);}
   if(legacyProof){
    await this.archives.assertClosed(legacyFiles);check();
    if(legacyFiles.some((p,i)=>archiveFileIdentity(p)!==identities[i]))throw Error('旧原生历史在归档前变化，未切换账号');
    archive=this.archives.begin(nativeId,targetAccount,members[0].owner,legacyProof,legacyFiles,members.map(m=>m.id));
    this.archives.move(archive,check);
   }
   for(const member of members){check();
    for(const kind of KINDS){const source=this.path(member.home,kind,member.id);if(!exists(source)){if(kind==='conversations')throw Error('原生会话存储不存在');continue;}const st=lstatSync(source);if(st.isSymbolicLink()||!(st.isFile()||st.isDirectory())||realpathSync(source)!==source)throw Error('原生历史挂载源不合法');
     const destination=this.path(targetHome,kind,member.id,true);if(destination!==source){if(exists(destination)){if(!lstatSync(destination).isSymbolicLink()||readlinkSync(destination)!==source||realpathSync(destination)!==source)throw new AgyHistoryConflictError(targetAccount);links.push({path:destination,target:source,created:false});}
      else{if(archive)this.archives.beforeMount(archive,destination,source);symlinkSync(source,destination);links.push({path:destination,target:source,created:true});}}
     registrations.push({id:member.id,owner:member.owner,kind,source});
    }
   }
   for(const member of members){check();const loaded=await this.read(targetHome,member.id,cwd);if(loaded.status!=='CASCADE_RUN_STATUS_IDLE'||loaded.fingerprint!==member.trajectory.fingerprint||loaded.steps.length!==member.trajectory.steps.length)throw Error('目标账号的主会话或子代理上下文不一致，未发送消息');}
   for(const member of members){check();const stable=await this.read(member.home,member.id,cwd);if(stable.status!=='CASCADE_RUN_STATUS_IDLE'||stable.fingerprint!==member.trajectory.fingerprint)throw Error('原始历史在校验期间变化，未切换账号');}
   check();this.store.transaction(()=>{for(const member of members)this.owners.record(member.id,member.owner,'verified-native-data');for(const r of registrations)this.store.exec('INSERT OR REPLACE INTO agy_native_data_mounts VALUES(?,?,?,?,?,?)',nativeId,r.id,targetAccount,r.owner,r.kind,r.source);if(archive)this.archives.commit(archive);});
   return {continuity:'same-history',nativeId,sourceNativeId:nativeId,sourceFingerprint:first.fingerprint,fingerprint:members[0].trajectory.fingerprint,steps:members[0].trajectory.steps.length,members:members.map(m=>({id:m.id,owner:m.owner,steps:m.trajectory.steps.length,fingerprint:m.trajectory.fingerprint})),...(archive?{legacyArchiveId:archive.id}:{})} as SharedHistoryResult;
  }catch(e:any){
   if(unknownController(e)&&!e?.controller?.snapshotOnly){if(archive)this.archives.deferController(archive,e.controller||{});else this.archives.deferUnknownController(nativeId,targetAccount,this.account(sourceHome),e.controller||{});throw e;}
   if(archive)await this.archives.rollback(archive);else for(const link of links.reverse())if(link.created&&exists(link.path)&&lstatSync(link.path).isSymbolicLink()&&readlinkSync(link.path)===link.target)unlinkSync(link.path);throw e;
  }
 }
}
