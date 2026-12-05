import {networkEnvironment} from './network.js';
import {spawn} from 'node:child_process';
import {existsSync,realpathSync,statSync,readdirSync,readFileSync} from 'node:fs';
import {join,resolve,sep,extname,isAbsolute} from 'node:path';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {AgyChats} from './agy-chat.js';
import {agyExecutable,safeAgyError} from './agy-driver.js';
import {AgyDocuments,maskSecrets,digest,agyHome} from './agy-control-files.js';
import {HttpError} from './manager.js';
import {gitView} from './git.js';
import {defaultAgyLaunch,agyReadQueries,type AgyReadQuery,type AgyQueryResult,type AgyDocument} from '../shared/agy-controls.js';

export interface NativeControlOutput {stdout:string;stderr:string;code:number|null;interrupted:boolean;authenticationRequired:boolean;}
export type NativeControlRunner=(executable:string,args:string[],cwd:string,timeout:number)=>Promise<NativeControlOutput>;
/** Separate from the agent driver. Only the closed command catalogue below can
 * call this runner; no arbitrary prompt, control JSON, or shell interpolation. */
export const runNativeControl:NativeControlRunner=(exe,args,cwd,timeout)=>new Promise((resolvePromise,reject)=>{
  const child=spawn(exe,args,{cwd,env:networkEnvironment({...process.env,NO_COLOR:'1'}),stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
  let stdout='',stderr='',interrupted=false,authenticationRequired=false,killTimer:ReturnType<typeof setTimeout>|undefined;
  const signal=(sig:NodeJS.Signals)=>{try{if(child.pid&&process.platform!=='win32')process.kill(-child.pid,sig);else child.kill(sig);}catch{}};
  const stop=()=>{if(interrupted)return;interrupted=true;signal('SIGTERM');killTimer=setTimeout(()=>signal('SIGKILL'),800);killTimer.unref();};
  const timer=setTimeout(stop,timeout);timer.unref();
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  const auth=(text:string)=>{if(/authentication required|visit the URL to log in|paste the authorization code|Waiting for authentication/i.test(text)){authenticationRequired=true;stop();}};
  child.stdout.on('data',s=>{stdout+=s;auth(stdout.slice(-24000));if(Buffer.byteLength(stdout)>2*1024*1024){stdout=stdout.slice(0,1024*1024);stop();}});
  child.stderr.on('data',s=>{stderr=(stderr+s).slice(-24000);auth(stderr);});
  child.on('error',e=>{clearTimeout(timer);clearTimeout(killTimer);reject(e);});
  child.on('close',code=>{clearTimeout(timer);clearTimeout(killTimer);resolvePromise({stdout,stderr,code,interrupted,authenticationRequired});});
});
export function queryArguments(query:AgyReadQuery):string[]{
  if(query==='models')return ['models'];
  if(query==='agents')return [query,'--output-format','json'];
  if(query==='plugins')return ['plugin','list'];
  if(!agyReadQueries.includes(query))throw new HttpError(400,'不支持的原生查询');
  return ['-p','/'+query,'--output-format','json'];
}
function publicOutput(value:string):string {
  return safeAgyError(value.replace(/https:\/\/accounts\.google\.com\/\S+/g,'[原生登录链接未公开]')).slice(0,3000);
}
export class AgyControls {
  constructor(readonly chats:AgyChats,readonly runner:NativeControlRunner=runNativeControl){
    chats.store.db.exec("CREATE TABLE IF NOT EXISTS agy_control_ops(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL,result TEXT,created_at INTEGER NOT NULL)");
    chats.store.exec("UPDATE agy_control_ops SET state='uncertain' WHERE state='pending'");
  }
  documents(id:string){const session=this.chats.row(id);return new AgyDocuments(this.chats.config,this.chats.store.workspace(session.workspace_id)!.path);}
  catalog(id:string){const s=this.chats.row(id),d=this.documents(id);return {...d.catalog(),scopes:d.roots,launch:s.launch||defaultAgyLaunch(),nativeId:s.native_id};}
  private assertIdle():void {
    if(this.chats.store.one("SELECT operation_id FROM agy_native_undo_ops WHERE state IN ('prepared','dispatched','uncertain') LIMIT 1"))throw new HttpError(409,'原生回退尚未确认，不能修改原生配置');
    for(const [table,states] of [['runs',"('queued','starting','running','retrying','waiting_for_user','cancelling')"],['claude_chat_runs',"('starting','running','waiting','stopping')"],['agy_chat_runs',"('starting','running','waiting','stopping')"]]){
      if(this.chats.store.one(`SELECT id FROM ${table} WHERE state IN ${states} LIMIT 1`))throw new HttpError(409,'有任务正在执行，请在任务结束后修改原生配置');
    }
    for(const table of ['agy_chat_meta','claude_chat_meta'])for(const row of this.chats.store.all<{tasks:string}>(`SELECT tasks FROM ${table}`))if(JSON.parse(row.tasks).some((t:any)=>['running','observed'].includes(t.state)))throw new HttpError(409,'仍有原生后台任务，配置尚未修改');
  }
  operation(id:string,op:string){this.chats.row(id);const r=this.chats.store.one<any>('SELECT state,result FROM agy_control_ops WHERE id=? AND session_id=?',op,id);return r?{state:r.state,result:r.result?JSON.parse(r.result):null}:{state:'not_started'};}
  private async mutate(id:string,op:string,body:unknown,fn:()=>Promise<unknown>):Promise<any>{return this.chats.serial('send-admission',async()=>{
    this.chats.store.assertWorkspaceMutable(this.chats.row(id).workspace_id);
    const hash=digest(JSON.stringify(body)),old=this.chats.store.one<any>('SELECT * FROM agy_control_ops WHERE id=?',op);
    if(old){if(old.session_id!==id||old.digest!==hash)throw new HttpError(409,'此操作编号已用于其他请求');if(old.state!=='done')throw new HttpError(409,'上次控制操作结果待核对，不会自动重复');return {...JSON.parse(old.result),duplicate:true};}
    if(this.chats.store.one('SELECT operation_id FROM retired_operations WHERE operation_id=?',op))throw new HttpError(410,'原操作所属会话已删除');
    this.assertIdle();this.chats.store.exec('INSERT INTO agy_control_ops VALUES(?,?,?,?,?,?)',op,id,hash,'pending',null,Date.now());
    try{
      // Config takes effect at the next native startup, with the same native ID.
      for(const sessionId of [...this.chats.runtimes.keys()])await this.chats.release(sessionId);
      this.assertIdle();
      const value=await fn();const result={result:value,applies:'next_native_start',taskSubmitted:false};
      this.chats.store.exec("UPDATE agy_control_ops SET state='done',result=? WHERE id=?",JSON.stringify(result),op);
      this.chats.events.publish(null,null,'agy_configuration_changed',{},true);return result;
    }catch(e){this.chats.store.exec("UPDATE agy_control_ops SET state='uncertain',result=? WHERE id=?",JSON.stringify({error:publicOutput(String(e))}),op);throw e;}
  });}
  async query(id:string,query:AgyReadQuery):Promise<AgyQueryResult>{
    if(query==='models'&&this.chats.accounts.list().length){const session=this.chats.row(id);return {ok:true,query,data:{models:this.chats.accounts.models(session.account_mode==='manual'?session.account_id:undefined),source:'account_pool'},at:Date.now(),agentTurnStarted:false};}
    const cwd=this.documents(id).cwd,executable=agyExecutable(this.chats.config);
    if(!executable)return {ok:false,query,error:'官方 agy 未安装',at:Date.now(),agentTurnStarted:false};
    return this.chats.serial('native-query',async()=>{
      try{const output=await this.runner(executable,queryArguments(query),cwd,12000);
        if(output.authenticationRequired)return {ok:false,query,error:'需要先完成原生登录；此次查询未启动模型任务。',authenticationRequired:true,at:Date.now(),agentTurnStarted:false};
        if(output.interrupted||output.code!==0)return {ok:false,query,error:publicOutput(output.stderr||'原生查询超时或失败；没有自动重试'),at:Date.now(),agentTurnStarted:false};
        let data:unknown;try{data=maskSecrets(JSON.parse(output.stdout));}catch{data=undefined;}
        if(data&&typeof data==='object'&&'conversation_id' in data&&'num_turns' in data&&Number(data.num_turns)>0)return {ok:false,query,error:'此 CLI 返回了生成轮次，未按只读查询执行；请核对原生版本，不会自动再次查询。',data,at:Date.now(),agentTurnStarted:true};
        return {ok:true,query,...(data!==undefined?{data}:{output:publicOutput(output.stdout)}),at:Date.now(),agentTurnStarted:false};
      }catch(e){return {ok:false,query,error:publicOutput(String(e)),at:Date.now(),agentTurnStarted:false};}
    });
  }
  save(id:string,b:{operation_id:string;scope:AgyDocument['scope'];path:string;content:string;revision:string;confirmed:true}){
    // Parse/validate the destination before closing any idle runtime.
    this.documents(id).path(b.scope,b.path);
    return this.mutate(id,b.operation_id,b,async()=>this.documents(id).save(b.scope,b.path,b.content,b.revision));
  }
  plugin(id:string,b:{operation_id:string;action:'install'|'enable'|'disable'|'uninstall';target:string;confirmed:true}){
    const cwd=this.documents(id).cwd;let target=b.target;
    if(b.action==='install'){
      if(!isAbsolute(target))target=resolve(cwd,target);
      if(!existsSync(target)||!statSync(target).isDirectory()||!existsSync(join(target,'plugin.json')))throw new HttpError(400,'请选择含 plugin.json 的本机插件目录');
      target=realpathSync(target);
    }else if(!/^[a-zA-Z0-9_-]{1,160}$/.test(target))throw new HttpError(400,'插件名称格式无效');
    return this.mutate(id,b.operation_id,b,async()=>{
      const exe=agyExecutable(this.chats.config);if(!exe)throw new HttpError(400,'官方 agy 未安装');
      const output=await this.runner(exe,['plugin',b.action,target],cwd,18000);
      if(output.interrupted||output.code!==0)throw new HttpError(409,publicOutput(output.stderr||'插件操作未确认完成；请查询列表核对，不要盲目重试'));
      return {action:b.action,target,output:publicOutput(output.stdout),nativeExitCode:output.code};
    });
  }
  files(id:string,path='',rootIndex=0){
    const session=this.chats.row(id),roots=[this.documents(id).cwd,...(session.launch?.directories||[])],root=roots[rootIndex];if(!root)throw new HttpError(400,'工作目录不存在');
    const base=realpathSync(root),file=realpathSync(resolve(base,path));if(file!==base&&!file.startsWith(base+sep))throw new HttpError(403,'文件不属于此会话工作目录');
    const stat=statSync(file);
    if(stat.isDirectory()){const all=readdirSync(file,{withFileTypes:true}).filter(x=>x.name!=='.git').sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name));return {kind:'directory',roots,path,root:rootIndex,entries:all.slice(0,300).map(x=>({name:x.name,directory:x.isDirectory(),symlink:x.isSymbolicLink(),path:path?path+'/'+x.name:x.name})),truncated:all.length>300};}
    if(!stat.isFile()||stat.size>32*1024*1024)throw new HttpError(400,'文件不是普通文件或超过 32 MB');
    const image=['.png','.jpg','.jpeg','.gif','.webp'].includes(extname(file).toLowerCase());
    if(image)return {kind:'image',path,root:rootIndex,bytes:stat.size,url:'/api/agy-chat/'+id+'/file?path='+encodeURIComponent(file)};
    if(stat.size>256*1024)return {kind:'large',path,root:rootIndex,bytes:stat.size,message:'文件较大，请下载查看。'};
    const raw=readFileSync(file);return {kind:raw.includes(0)?'binary':'text',path,root:rootIndex,bytes:stat.size,...(!raw.includes(0)?{content:raw.toString('utf8')}:{})};
  }
  async diff(id:string){return {...await gitView(this.documents(id).cwd),scope:'工作区当前 Git 改动，不代表全部由本会话产生；这里只读查看，不执行回滚。'};}
}

export function registerAgyControls(app:FastifyInstance,chats:AgyChats):AgyControls {
  const service=new AgyControls(chats),id=z.string().uuid(),scope=z.enum(['workspace','shared','cli']);
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/functions',req=>service.catalog(id.parse(req.params.id)));
  app.get<{Params:{id:string};Querystring:{scope:string;path:string}}>('/api/agy-chat/:id/config-file',req=>service.documents(id.parse(req.params.id)).read(scope.parse(req.query.scope),z.string().max(500).parse(req.query.path)));
  app.put<{Params:{id:string}}>('/api/agy-chat/:id/config-file',req=>service.save(id.parse(req.params.id),z.object({operation_id:id,scope,path:z.string().max(500),content:z.string().max(256*1024),revision:z.string().regex(/^(missing|[a-f0-9]{64})$/),confirmed:z.literal(true)}).strict().parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/native-query',req=>service.query(id.parse(req.params.id),z.object({query:z.enum(agyReadQueries)}).strict().parse(req.body).query));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/plugin',req=>service.plugin(id.parse(req.params.id),z.object({operation_id:id,action:z.enum(['install','enable','disable','uninstall']),target:z.string().trim().min(1).max(4000),confirmed:z.literal(true)}).strict().parse(req.body)));
  app.get<{Params:{id:string;operation:string}}>('/api/agy-chat/:id/control-operations/:operation',req=>service.operation(id.parse(req.params.id),id.parse(req.params.operation)));
  app.get<{Params:{id:string};Querystring:{path?:string;root?:string}}>('/api/agy-chat/:id/files',req=>service.files(id.parse(req.params.id),z.string().max(4000).parse(req.query.path||''),z.coerce.number().int().min(0).max(12).parse(req.query.root||'0')));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/diff',req=>service.diff(id.parse(req.params.id)));
  return service;
}
