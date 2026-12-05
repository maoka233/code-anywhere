import {createServer, type Server, type Socket} from 'node:net';
import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {join, resolve} from 'node:path';
import {tmpdir, homedir} from 'node:os';
import {chmodSync, mkdirSync, existsSync, copyFileSync, unlinkSync, readFileSync} from 'node:fs';
import {atomicJson, readJson, type Config} from './config.js';

export interface AgyHookInput {
  kind: string; conversationId: string; stepIdx?: number; lastUserInput?:string;
  workspacePaths?: string[]; toolCall?: {name:string; args:Record<string, unknown>};
  fullyIdle?: boolean; terminationReason?: string; modelName?: string;
  transcriptPath?:string; artifactDirectoryPath?:string; invocationNum?:number; initialNumSteps?:number;
}
export interface AgyHookDecision {fatalError?:string;decision?: 'allow'|'deny'|'continue'; reason?: string; injectSteps?:Array<{userMessage?:string;ephemeralMessage?:string;toolCall?:Record<string,unknown>;systemMessage?:{systemMessage:string;metadata?:Record<string,string>;media:Array<{mimeType:string;inlineData:string;displayName?:string}>}}>; terminationBehavior?:''|'force_continue'|'terminate';}
const deny = (reason:string): AgyHookDecision => ({decision:'deny',reason});
const quote = (s:string) => "'"+s.replaceAll("'", "'\\''")+"'";

/** One scoped IPC channel per driver. This carries hook decisions, never model
 * traffic. It is not exposed through the public HTTP listener. */
export class AgyHookBridge {
  readonly token = randomBytes(32).toString('hex');
  readonly path = join(tmpdir(), 'pa-agy-'+randomUUID()+'.sock');
  readonly ready: Promise<void>;
  private server: Server;
  private sockets = new Set<Socket>();
  private closed = false;
  constructor(private handle:(input:AgyHookInput,signal:AbortSignal)=>Promise<AgyHookDecision>) {
    this.server=createServer(socket=>this.accept(socket));
    this.ready=new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(this.path,()=>{chmodSync(this.path,0o600);resolve();});});
  }
  private accept(socket:Socket):void {
    this.sockets.add(socket);const abort=new AbortController();let buf='',received=false;
    socket.setTimeout(310000,()=>socket.destroy());
    socket.on('error',()=>{});socket.on('close',()=>{this.sockets.delete(socket);abort.abort();});
    socket.on('data',chunk=>{
      if(received)return;buf+=chunk.toString('utf8');
      if(Buffer.byteLength(buf)>1024*1024){received=true;socket.end(JSON.stringify(deny('确认请求过大'))+'\n');return;}
      const end=buf.indexOf('\n');if(end<0)return;received=true;
      void (async()=>{try{
        const message=JSON.parse(buf.slice(0,end)),given=Buffer.from(String(message.token||''));
        const expected=Buffer.from(this.token);
        if(given.length!==expected.length||!timingSafeEqual(given,expected))throw Error('确认通道身份不匹配');
        if(this.closed)throw Error('确认通道已关闭');
        const input=message.input;
        if(!input||typeof input.conversationId!=='string'||!['PreToolUse','PostToolUse','Stop','PreInvocation','PostInvocation'].includes(message.kind))throw Error('原生确认请求格式无效');
        const value=await this.handle({...input,kind:message.kind},abort.signal);
        if(!socket.destroyed)socket.end(JSON.stringify(value)+'\n');
      }catch(e){if(!socket.destroyed)socket.end(JSON.stringify({...deny(e instanceof Error?e.message:'确认失败'),fatalError:'context_unavailable'})+'\n');}})();
    });
  }
  async close():Promise<void> {
    if(this.closed)return;this.closed=true;
    for(const socket of this.sockets)socket.destroy();
    await this.ready.catch(()=>{});
    await new Promise<void>(done=>this.server.close(()=>done()));
    try{unlinkSync(this.path);}catch(e:any){if(e.code!=='ENOENT')throw e;}
  }
}

/** Explicit setup only. Existing named hooks are retained and backed up. The
 * helper is a no-op outside drivers carrying this adapter's scoped IPC env. */
export function installAgyHooks(config:Config,home=homedir()):{path:string;changed:boolean} {
  const dir=join(home,'.gemini/config'),path=join(dir,'hooks.json');
  const script=join(config.root,'scripts/agy-media-hook.mjs');
  if(!existsSync(script))throw Error('Antigravity 确认桥接脚本缺失');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const current=readJson<Record<string,unknown>>(path,{});
  if(!current||typeof current!=='object'||Array.isArray(current))throw Error('已有 hooks.json 格式异常，未覆盖');
  const command=(kind:string)=>`${quote(process.execPath)} ${quote(resolve(script))} ${kind}`;
  const entry={enabled:true,PreToolUse:[{matcher:'*',hooks:[{type:'command',command:command('PreToolUse'),timeout:310}]}],
    PostToolUse:[{matcher:'*',hooks:[{type:'command',command:command('PostToolUse'),timeout:10}]}],
    PreInvocation:[{type:'command',command:command('PreInvocation'),timeout:10}],
    PostInvocation:[{type:'command',command:command('PostInvocation'),timeout:10}],
    Stop:[{type:'command',command:command('Stop'),timeout:310}]};
  if(JSON.stringify(current['pi-anywhere-agy'])===JSON.stringify(entry))return {path,changed:false};
  if(existsSync(path))copyFileSync(path,path+'.before-pi-anywhere-'+Date.now());
  atomicJson(path,{...current,'pi-anywhere-agy':entry});
  return {path,changed:true};
}
export function agyHooksInstalled():boolean {
  try{const value=JSON.parse(readFileSync(join(homedir(),'.gemini/config/hooks.json'),'utf8'));return value?.['pi-anywhere-agy']?.enabled===true;}catch{return false;}
}
