import {DatabaseSync,backup} from 'node:sqlite';
import {lstatSync,realpathSync,mkdirSync,mkdtempSync,chmodSync,linkSync,rmSync,openSync,closeSync,fsyncSync} from 'node:fs';
import {join,resolve} from 'node:path';
import type {Config} from './config.js';
import {NativeAgyHistoryClient,nativeAgyStepPayload,type NativeAgyHistoryFactory,type NativeAgyTrajectory} from './agy-native-history.js';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_DATABASE_BYTES=256*1024*1024;
function directory(path:string):void {
 const st=lstatSync(path);if(!st.isDirectory()||st.isSymbolicLink()||realpathSync(path)!==resolve(path))throw Error('原生历史目录不安全，未复制或切换账号');
}
function conversationDirectory(home:string,create=false):string {
 directory(home);let dir=home;
 for(const name of ['.gemini','antigravity-cli','conversations']){dir=join(dir,name);if(create)mkdirSync(dir,{recursive:true,mode:0o700});directory(dir);}
 return dir;
}
/** Copy only ONE newly forked conversation database. SQLite's online backup API
 * captures WAL consistently. No native tables/rows are rewritten, and no auth,
 * account configuration, global summaries or original database is copied.
 * A private stage + hard link gives atomic CREATE-ONLY publication. */
export async function copyNativeConversationSnapshot(sourceHome:string,targetHome:string,nativeId:string):Promise<void>{
 if(!uuid.test(nativeId)||resolve(sourceHome)===resolve(targetHome))throw Error('无效的原生历史迁移目标');
 const source=join(conversationDirectory(sourceHome),nativeId+'.db'),destination=conversationDirectory(targetHome,true),target=join(destination,nativeId+'.db');
 const st=lstatSync(source);if(!st.isFile()||st.isSymbolicLink()||st.size>MAX_DATABASE_BYTES||st.size<512)throw Error('原生分支不是受支持的独立会话存储');
 const stage=mkdtempSync(join(destination,'.pi-anywhere-transfer-'));chmodSync(stage,0o700);const snapshot=join(stage,'snapshot.db');let db:DatabaseSync|undefined;
 try{
  db=new DatabaseSync(source,{readOnly:true});await backup(db,snapshot);db.close();db=undefined;
  chmodSync(snapshot,0o600);if(lstatSync(snapshot).size>MAX_DATABASE_BYTES)throw Error('原生会话存储过大，未切换账号');
  const verify=new DatabaseSync(snapshot,{readOnly:true});try{const checks=verify.prepare('PRAGMA quick_check').all();if(checks.length!==1||Object.values(checks[0])[0]!=='ok')throw Error('原生历史快照完整性检查失败');}finally{verify.close();}
  const fd=openSync(snapshot,'r');try{fsyncSync(fd);}finally{closeSync(fd);}
  linkSync(snapshot,target); // EEXIST is deliberately an error; never overwrite a branch.
  const parent=openSync(destination,'r');try{fsyncSync(parent);}finally{closeSync(parent);}
 }finally{db?.close();rmSync(stage,{recursive:true,force:true});}
}
export interface AgyNativeTransferRequest {config:Config;cwd:string;sourceHome:string;targetHome:string;nativeId:string;isCancelled?:()=>boolean;}
export interface AgyNativeTransferResult {nativeId:string;sourceNativeId:string;sourceFingerprint:string;fingerprint:string;steps:number;}
export type AgyNativeTransfer=(request:AgyNativeTransferRequest)=>Promise<AgyNativeTransferResult>;
export async function transferNativeAgyConversation(request:AgyNativeTransferRequest,native:NativeAgyHistoryFactory=c=>NativeAgyHistoryClient.open(c)):Promise<AgyNativeTransferResult>{
 const {config,cwd,sourceHome,targetHome,nativeId}=request;
 const source=await native({config,cwd,home:sourceHome,nativeId});let fork:string,full:NativeAgyTrajectory,original:NativeAgyTrajectory;
 try{
  original=await source.read(nativeId);if(original.status!=='CASCADE_RUN_STATUS_IDLE'||!original.steps.length)throw Error('原生历史尚未空闲或为空，未切换账号');
  fork=await source.forkAll(original);full=await source.read(fork);
  if(full.status!=='CASCADE_RUN_STATUS_IDLE'||full.steps.length<original.steps.length||original.steps.some((step,i)=>nativeAgyStepPayload(step)!==nativeAgyStepPayload(full.steps[i])))throw Error('原生分支没有保留完整上下文，未切换账号');
  const stable=await source.read(nativeId);if(stable.fingerprint!==original.fingerprint||stable.status!=='CASCADE_RUN_STATUS_IDLE')throw Error('原始历史在迁移期间变化，未切换账号');
 }finally{await source.close();}
 await copyNativeConversationSnapshot(sourceHome,targetHome,fork);
 const target=await native({config,cwd,home:targetHome,nativeId:fork});
 try{const loaded=await target.read(fork);if(loaded.status!=='CASCADE_RUN_STATUS_IDLE'||loaded.fingerprint!==full.fingerprint||loaded.steps.length!==full.steps.length)throw Error('目标账号的原生上下文校验失败，原会话未改变');}
 finally{await target.close();}
 return {nativeId:fork,sourceNativeId:nativeId,sourceFingerprint:original.fingerprint,fingerprint:full.fingerprint,steps:full.steps.length};
}
