import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createReadStream,existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Config} from './config.js';
import type {AgyAttachmentProbeReport} from './agy-attachment-compatibility-probe.js';

const runFile=promisify(execFile);
export const AGY_ATTACHMENT_CONTRACT='isolated-native-attachments-v1';
export const AGY_ATTACHMENT_REQUIRED_CHECKS=[
  'multi-image-user-role','generic-file-read','image-only-turn',
  'native-history-media-readback','text-continuation-no-reinjection','fatal-hook-stops-before-model',
] as const;
export interface AgyAttachmentIdentity {
  executable:string;version:string;binarySha256:string;adapterSha256:string;
  platform:string;arch:string;fingerprint:string;signature:string;
}
export interface AgyAttachmentCertificate {
  contract:string;fingerprint:string;version:string;binarySha256:string;adapterSha256:string;
  platform:string;arch:string;verifiedAt:string;proof:AgyAttachmentProbeReport;
}
export interface AgyAttachmentCompatibilityStatus {
  state:'unchecked'|'checking'|'verified'|'unavailable';
  version?:string;verifiedAt?:string;reason?:string;retryAt?:number;
  contract:string;
}
export class AgyAttachmentExecutableChanged extends Error {
  constructor(){super('agy 程序或图片通道适配器在检查期间发生变化，需要重新自动验证');}
}

const identities=new Map<string,{signature:string;value:Promise<AgyAttachmentIdentity>}>();
function metadata(path:string):string {
  const s=statSync(path,{bigint:true});
  if(!s.isFile())throw Error('agy 程序或图片适配文件不是普通文件');
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.mode].join(':');
}
function adapterFiles(config:Config):string[] {
  const ext=import.meta.url.endsWith('.ts')?'.ts':'.js';
  return [
    fileURLToPath(import.meta.url),
    ...['agy-attachment-compatibility-probe','agy-attachments','agy-native-media','agy-native-history','agy-driver','agy-hooks']
      .map(name=>fileURLToPath(new URL('./'+name+ext,import.meta.url))),
    ...['agy-worker.mjs','native-process-worker.mjs','agy-media-hook.mjs','agy-hook.mjs']
      .map(name=>join(config.root,'scripts',name)),
  ];
}
function signature(executable:string,files:string[]):string {
  return JSON.stringify([realpathSync(executable),metadata(executable),
    ...files.map(path=>[path,existsSync(path)?metadata(path):'absent'])]);
}
async function digest(path:string):Promise<string>{
  const hash=createHash('sha256');
  for await(const bytes of createReadStream(path))hash.update(bytes);
  return hash.digest('hex');
}
/** Metadata avoids repeatedly hashing the 200+ MiB native executable. Any
 * inode, size, mtime or ctime change triggers a fresh digest and version read. */
export async function identifyAgyAttachment(config:Config,requested:string):Promise<AgyAttachmentIdentity>{
  const executable=realpathSync(requested),files=adapterFiles(config),current=signature(executable,files);
  const key=executable+'\0'+resolve(config.root),prior=identities.get(key);
  if(prior?.signature===current)return prior.value;
  const value=(async()=>{
    const result=await runFile(executable,['--version'],{encoding:'utf8',timeout:8000,maxBuffer:65536});
    const version=result.stdout.trim().match(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?(?=\s|$)/)?.[0];
    if(!version)throw Error('无法识别 agy 的真实版本，附件已保留，未发送文本降级任务');
    const binarySha256=await digest(executable);
    const adapterHash=createHash('sha256').update(AGY_ATTACHMENT_CONTRACT);
    for(const path of files)adapterHash.update(path+'\0'+(existsSync(path)?await digest(path):'absent')+'\0');
    const adapterSha256=adapterHash.digest('hex');
    if(signature(executable,files)!==current)throw new AgyAttachmentExecutableChanged();
    const fingerprint=createHash('sha256').update(JSON.stringify([
      AGY_ATTACHMENT_CONTRACT,executable,binarySha256,adapterSha256,version,process.platform,process.arch,
    ])).digest('hex');
    return {executable,version,binarySha256,adapterSha256,platform:process.platform,arch:process.arch,fingerprint,signature:current};
  })();
  identities.set(key,{signature:current,value});
  try{return await value;}catch(error){if(identities.get(key)?.value===value)identities.delete(key);throw error;}
}
export function assertAgyAttachmentIdentity(config:Config,identity:AgyAttachmentIdentity):void{
  if(signature(identity.executable,adapterFiles(config))!==identity.signature)throw new AgyAttachmentExecutableChanged();
}
export function validAgyAttachmentProof(proof:unknown):proof is AgyAttachmentProbeReport{
  const p=proof as AgyAttachmentProbeReport|undefined;
  return !!p&&Array.isArray(p.checks)&&AGY_ATTACHMENT_REQUIRED_CHECKS.every(check=>p.checks.includes(check))
    &&Number.isSafeInteger(p.simulatedModelRequests)&&p.simulatedModelRequests>0&&p.simulatedModelRequests<=20
    &&p.fatalTurnModelRequests===0;
}
function certificatePath(config:Config,identity:AgyAttachmentIdentity):string{
  return join(config.dataDir,'agy-attachment-compatibility',identity.fingerprint+'.json');
}
function readCertificate(config:Config,identity:AgyAttachmentIdentity):AgyAttachmentCertificate|undefined{
  try{
    const path=certificatePath(config,identity),st=lstatSync(path);
    if(!st.isFile()||st.isSymbolicLink()||st.size>65536)return;
    const value=JSON.parse(readFileSync(path,'utf8')) as AgyAttachmentCertificate;
    if(value.contract!==AGY_ATTACHMENT_CONTRACT||value.fingerprint!==identity.fingerprint||
       value.version!==identity.version||value.binarySha256!==identity.binarySha256||
       value.adapterSha256!==identity.adapterSha256||value.platform!==identity.platform||
       value.arch!==identity.arch||!Number.isFinite(Date.parse(value.verifiedAt))||!validAgyAttachmentProof(value.proof))return;
    return value;
  }catch{return;}
}
function saveCertificate(config:Config,identity:AgyAttachmentIdentity,value:AgyAttachmentCertificate):void{
  const path=certificatePath(config,identity),dir=join(config.dataDir,'agy-attachment-compatibility');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const st=lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink())throw Error('图片兼容验证缓存目录不安全');
  const temp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});renameSync(temp,path);
}
const reason=(error:unknown)=>String(error instanceof Error?error.message:error)
  .replace(/\b(sk-[\w-]{12,}|AIza[\w-]{20,}|Bearer\s+[^\s"']+)/gi,'[已隐藏凭据]')
  .replace(/((?:api[_-]?key|access_token|refresh_token|password|secret)\s*[=:]\s*)[^\s,;]+/gi,'$1[已隐藏]').slice(0,600);

/** Verified automatic admission for the native Hook media carrier, scoped to
 * exact executable + adapter content rather than a manual semver allowlist or
 * an unchecked wildcard. Per-turn native history readback still applies. */
export class AgyAttachmentCompatibility {
  private running=new Map<string,Promise<AgyAttachmentCertificate>>();
  private failures=new Map<string,{reason:string;retryAt:number}>();
  private states=new Map<string,AgyAttachmentCompatibilityStatus>();
  constructor(private now:()=>number=Date.now,private retryMs=30000){}
  status(config:Config):AgyAttachmentCompatibilityStatus{
    return {...this.states.get(resolve(config.dataDir))||{state:'unchecked',contract:AGY_ATTACHMENT_CONTRACT}};
  }
  async isVerified(config:Config,executable:string):Promise<boolean>{
    try{
      const identity=await identifyAgyAttachment(config,executable),saved=readCertificate(config,identity);
      if(!saved)return false;
      assertAgyAttachmentIdentity(config,identity);
      this.states.set(resolve(config.dataDir),{state:'verified',version:identity.version,verifiedAt:saved.verifiedAt,contract:AGY_ATTACHMENT_CONTRACT});
      return true;
    }catch{return false;}
  }
  async ensure(config:Config,executable:string,probe:()=>Promise<AgyAttachmentProbeReport>):Promise<AgyAttachmentIdentity>{
    const identity=await identifyAgyAttachment(config,executable),scope=resolve(config.dataDir),key=scope+'\0'+identity.fingerprint;
    const set=(state:Omit<AgyAttachmentCompatibilityStatus,'contract'|'version'>)=>this.states.set(scope,{...state,version:identity.version,contract:AGY_ATTACHMENT_CONTRACT});
    const saved=readCertificate(config,identity);
    if(saved){assertAgyAttachmentIdentity(config,identity);set({state:'verified',verifiedAt:saved.verifiedAt});return identity;}
    const failed=this.failures.get(key);
    if(failed&&failed.retryAt>this.now()){set({state:'unavailable',...failed});throw Error(failed.reason);}
    let pending=this.running.get(key);
    if(!pending){
      set({state:'checking'});
      pending=Promise.resolve().then(async()=>{
        try{
          assertAgyAttachmentIdentity(config,identity);
          const proof=await probe();
          if(!validAgyAttachmentProof(proof))throw Error('隔离原生图片通道验证未完成全部检查');
          assertAgyAttachmentIdentity(config,identity);
          const certificate:AgyAttachmentCertificate={
            contract:AGY_ATTACHMENT_CONTRACT,fingerprint:identity.fingerprint,version:identity.version,
            binarySha256:identity.binarySha256,adapterSha256:identity.adapterSha256,
            platform:identity.platform,arch:identity.arch,verifiedAt:new Date(this.now()).toISOString(),proof,
          };
          saveCertificate(config,identity,certificate);this.failures.delete(key);
          set({state:'verified',verifiedAt:certificate.verifiedAt});return certificate;
        }catch(error){
          if(error instanceof AgyAttachmentExecutableChanged){set({state:'unchecked',reason:error.message});throw error;}
          const failure={reason:'agy '+identity.version+' 图片通道自动兼容验证未通过：'+reason(error)+'；附件已保留，未发送文本降级任务，稍后会自动重验',retryAt:this.now()+this.retryMs};
          this.failures.set(key,failure);set({state:'unavailable',...failure});throw Error(failure.reason);
        }finally{this.running.delete(key);}
      });
      this.running.set(key,pending);
    }
    await pending;assertAgyAttachmentIdentity(config,identity);return identity;
  }
}
export const agyAttachmentCompatibility=new AgyAttachmentCompatibility();
