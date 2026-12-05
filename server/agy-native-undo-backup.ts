import {DatabaseSync,backup} from 'node:sqlite';
import {lstatSync,realpathSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,renameSync,readdirSync,chmodSync,existsSync,rmSync,cpSync} from 'node:fs';
import {join,dirname,resolve,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import type {Config} from './config.js';
import type {SavedView} from './agy-history.js';
import type {NativeAgyTrajectory} from './agy-native-history.js';
import {undoHash,undoFileState,type UndoPlannedFile} from './agy-native-undo-files.js';
const runFile=promisify(execFile),UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export interface UndoGraphMember {id:string;owner:string|null;home:string;trajectory:NativeAgyTrajectory;}
export interface UndoArchiveManifest {id:string;sessionId:string;rootId:string;view:SavedView;members:UndoGraphMember[];entries:Array<{source:string;snapshot:string;directory:boolean;hash:string;mode:number}>;files:Array<{path:string;exists:boolean;snapshot?:string;hash:string;mode:number}>;}
export interface UndoArchiveStore {capture(id:string,sessionId:string,members:UndoGraphMember[],view:SavedView,files:UndoPlannedFile[]):Promise<UndoArchiveManifest>;load(id:string):UndoArchiveManifest;restore(manifest:UndoArchiveManifest,files:boolean):Promise<void>;}
const exists=(p:string)=>{try{lstatSync(p);return true;}catch(e:any){if(e.code==='ENOENT')return false;throw e;}};
function treeBytes(p:string):number {const s=lstatSync(p);if(s.isSymbolicLink()||!s.isFile()&&!s.isDirectory())throw Error('原生备份遇到非独立本地数据');if(s.isFile())return s.size;return readdirSync(p).reduce((n,f)=>n+treeBytes(join(p,f)),0);}
function treeHash(p:string):string {const s=lstatSync(p);if(s.isSymbolicLink())throw Error('备份条目被替换为链接');return s.isFile()?undoHash(readFileSync(p)):undoHash(JSON.stringify(readdirSync(p).sort().map(f=>[f,treeHash(join(p,f))])));}
function trustedNativePath(member:UndoGraphMember,kind:string){
 if(!UUID.test(member.id)||!['conversations','brain','annotations'].includes(kind))throw Error('原生备份标识无效');
 const home=realpathSync(member.home),p=join(home,'.gemini/antigravity-cli',kind,kind==='conversations'?member.id+'.db':kind==='annotations'&&!exists(join(home,'.gemini/antigravity-cli',kind,member.id))?member.id+'.pbtxt':member.id);let parent=dirname(p);
 while(!exists(parent))parent=dirname(parent);if(realpathSync(parent)!==parent)throw Error('原生备份目录已被重定向');
 if(exists(p)&&(lstatSync(p).isSymbolicLink()||realpathSync(p)!==p))throw Error('原生备份源不是规范路径');return p;
}
/** Immutable, data-only online snapshots. No token, config, global history DB,
 * or provider credential is copied. Restore is explicit and offline, never SQL
 * row rewriting or a replay of native model/tool operations. */
export class AgyNativeUndoArchive implements UndoArchiveStore {
 constructor(readonly config:Config){}
 private directory(id:string){if(!UUID.test(id))throw Error('回退备份编号不合法');return join(this.config.dataDir,'backups','native-undo',id);}
 async capture(id:string,sessionId:string,members:UndoGraphMember[],view:SavedView,files:UndoPlannedFile[]):Promise<UndoArchiveManifest>{
  const dir=this.directory(id);if(exists(dir))throw Error('回退备份已存在，不会覆盖');mkdirSync(dir,{recursive:true,mode:0o700});const m:UndoArchiveManifest={id,sessionId,rootId:members[0].id,view:structuredClone(view),members:structuredClone(members),entries:[],files:[]};let total=0;
  for(const member of members)for(const kind of ['conversations','brain','annotations']){
   const source=trustedNativePath(member,kind);if(!exists(source)){if(kind==='conversations')throw Error('原生历史文件不存在，未开始回退');continue;}
   total+=treeBytes(source);if(total>512*1024*1024)throw Error('本次原生历史备份超过512MB，未开始回退');const snapshot=join(dir,member.id+'-'+kind),st=lstatSync(source);
   if(kind==='conversations'){const db=new DatabaseSync(source,{readOnly:true});try{await backup(db,snapshot);}finally{db.close();}chmodSync(snapshot,0o600);}else cpSync(source,snapshot,{recursive:true,dereference:false,errorOnExist:true,force:false});
   m.entries.push({source,snapshot,directory:st.isDirectory(),hash:treeHash(snapshot),mode:st.mode&0o777});
  }
  for(let i=0;i<files.length;i++){const f=files[i],state=undoFileState(f.before.path);if(state.hash!==f.before.hash||state.exists!==f.before.exists)throw Error('备份时文件已变化，未开始回退');const snapshot=state.exists?join(dir,'project-file-'+i):undefined;if(snapshot){copyFileSync(state.path,snapshot);chmodSync(snapshot,0o600);}m.files.push({path:state.path,exists:state.exists,snapshot,hash:state.hash,mode:state.mode});}
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(m),{mode:0o600,flag:'wx'});return m;
 }
 load(id:string):UndoArchiveManifest {
  const dir=this.directory(id),m=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8')) as UndoArchiveManifest;if(m.id!==id||!UUID.test(m.sessionId)||!Array.isArray(m.members)||!Array.isArray(m.entries)||!Array.isArray(m.files))throw Error('回退备份格式不完整');
  for(const e of m.entries){if(!e.snapshot.startsWith(dir+sep)||realpathSync(e.snapshot)!==e.snapshot||treeHash(e.snapshot)!==e.hash)throw Error('原生备份内容核验失败');if(!m.members.some(member=>['conversations','brain','annotations'].some(kind=>trustedNativePath(member,kind)===e.source)))throw Error('备份目标不是已登记原生历史');}
  for(const f of m.files)if(f.exists&&(!f.snapshot||!f.snapshot.startsWith(dir+sep)||!lstatSync(f.snapshot).isFile()||lstatSync(f.snapshot).isSymbolicLink()||undoHash(readFileSync(f.snapshot))!==f.hash))throw Error('项目文件备份内容核验失败');return m;
 }
 async restore(manifest:UndoArchiveManifest,restoreFiles:boolean):Promise<void>{
  const m=this.load(manifest.id),files=m.entries.filter(e=>!e.directory).map(e=>e.source).flatMap(p=>[p,p+'-wal',p+'-shm']).filter(exists);
  // Refuse to replace a native database held by an external CLI or a controller.
  if(process.platform!=='darwin')throw Error('原生备份恢复尚未验证本平台');
  if(files.length){try{const out=await runFile('/usr/sbin/lsof',['-t','--',...files],{timeout:10000,maxBuffer:128*1024});if(out.stdout.trim())throw Error('原生历史仍被其他进程打开，未恢复备份');}catch(e:any){if(e.code!==1)throw e;}}
  const dir=join(this.directory(m.id),'restore-'+randomUUID());mkdirSync(dir,{mode:0o700});
  const entries:Array<{path:string;staged?:string;old?:string;installed?:boolean}>=[];
  for(const e of m.entries){const staged=join(dir,'next-'+entries.length);cpSync(e.snapshot,staged,{recursive:true,dereference:false});if(!e.directory)chmodSync(staged,e.mode||0o600);entries.push({path:e.source,staged});if(e.source.endsWith('.db'))for(const suffix of ['-wal','-shm'])if(exists(e.source+suffix))entries.push({path:e.source+suffix});}
  if(restoreFiles)for(const f of m.files){const staged=f.exists?join(dir,'next-'+entries.length):undefined;if(staged){copyFileSync(f.snapshot!,staged);chmodSync(staged,f.mode||0o600);}entries.push({path:f.path,staged});}
  const journal=()=>writeFileSync(join(dir,'journal.json'),JSON.stringify({manifest:m.id,entries}),{mode:0o600});journal();
  try{
   for(const e of entries){if(exists(e.path)&&lstatSync(e.path).isSymbolicLink())throw Error('恢复目标被替换为链接');mkdirSync(dirname(e.path),{recursive:true});if(exists(e.path)){e.old=join(dir,'previous-'+entries.indexOf(e));journal();renameSync(e.path,e.old);}if(e.staged){renameSync(e.staged,e.path);e.installed=true;}journal();}
  }catch(error){let rollback=true;for(const e of [...entries].reverse()){try{if(e.installed&&exists(e.path))rmSync(e.path,{recursive:true});if(e.old&&exists(e.old))renameSync(e.old,e.path);}catch{rollback=false;}}journal();if(!rollback)throw Error('备份恢复中断且回滚未确认；已保留恢复日志，不会重复操作');throw error;}
 }
}
