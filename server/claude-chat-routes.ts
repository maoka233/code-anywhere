import {registerClaudeConnections} from './claude-connection-routes.js';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {basename,join,resolve,extname} from 'node:path';
import {mkdirSync,writeFileSync,createReadStream,realpathSync,statSync,readdirSync} from 'node:fs';
import {getSessionMessages} from '@anthropic-ai/claude-agent-sdk';
import {ClaudeChats} from './claude-chat.js';
import type {DriverFactory} from './claude-chat-driver.js';
import {HttpError,type Manager} from './manager.js';
import {Auth} from './auth.js';
import {uid} from './store.js';
import {nativeBlock} from './claude-chat-events.js';
import type {ChatMessage} from '../shared/claude-chat.js';
const uuid=z.string().uuid(),text=z.string().max(64000),mode=z.enum(['default','acceptEdits','plan','auto','dontAsk','bypassPermissions']);
const mime=(name:string)=>({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.txt':'text/plain','.md':'text/plain','.json':'application/json'}[extname(name).toLowerCase()]||'application/octet-stream');
export function registerClaudeChats(app:FastifyInstance,manager:Manager,auth:Auth,factory?:DriverFactory){
 const service=new ClaudeChats(manager.config,manager.store,manager.events,manager,factory);
 registerClaudeConnections(app,service);
 const deletion=service.deletion;
 app.get<{Params:{id:string}}>('/api/claude-chat/:id/history',req=>service.history.points(req.params.id));
 app.get<{Params:{id:string;operation:string}}>('/api/claude-chat/:id/history/operations/:operation',req=>{service.row(req.params.id);const op=manager.store.one<any>("SELECT state,result FROM claude_chat_ops WHERE id=? AND session_id=? AND kind IN ('rewind','history-switch')",req.params.operation,req.params.id);return op?{state:op.state,result:op.result?JSON.parse(op.result):null}:{state:'not_started'};});
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/rewind-preview',req=>{const b=z.object({target:uuid,mode:z.enum(['conversation','files','both'])}).strict().parse(req.body);return service.history.preview(req.params.id,b.target,b.mode);});
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/rewind',req=>service.history.rewind(req.params.id,z.object({operation_id:uuid,target:uuid,mode:z.enum(['conversation','files','both']),expected_revision:z.string().length(64)}).strict().parse(req.body)));
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/history/switch',req=>service.history.switchVersion(req.params.id,z.object({operation_id:uuid,version_id:uuid,revision:z.number().int().min(1)}).strict().parse(req.body)));

 app.get<{Params:{id:string}}>('/api/claude-chat/:id/delete-preview',req=>deletion.preview(req.params.id));
 app.delete<{Params:{id:string}}>('/api/claude-chat/:id',req=>deletion.remove(req.params.id,z.object({operation_id:uuid,confirmed:z.literal(true),expected_revision:z.string().length(64)}).strict().parse(req.body)));
 app.get<{Params:{id:string}}>('/api/deleted-claude-chats/:id/cleanup',req=>deletion.receipt(req.params.id,true));
 const cleanup=setInterval(()=>{if(!service.closed)void deletion.clean().catch(()=>{});},60000);cleanup.unref();
 app.addHook('onClose',async()=>{clearInterval(cleanup);await deletion.cleaning;});
 app.get('/api/claude-chat/changes',(req,reply)=>{
  reply.hijack();reply.raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});reply.raw.write(': connected\n\n');
  const send=(e:any)=>{if(!['workspace_deleted','claude_session_deleted','claude_sessions_changed','workspaces_changed'].includes(e.type)||reply.raw.destroyed)return;if(reply.raw.writableLength>65536){reply.raw.end();return;}reply.raw.write(`event: change\ndata: ${JSON.stringify({type:e.type,...e.data})}\n\n`);};
  manager.events.on('event',send);const timer=setInterval(()=>{try{auth.device(req);if(reply.raw.writableLength>65536){reply.raw.end();return;}reply.raw.write(`event: heartbeat\ndata: ${JSON.stringify({at:Date.now()})}\n\n`);}catch{reply.raw.end();}},15000);timer.unref();
  reply.raw.on('close',()=>{clearInterval(timer);manager.events.off('event',send);});
 });
 const pathFor=(id:string,path:string)=>{const s=service.row(id),root=realpathSync(manager.store.workspace(s.workspace_id)!.path),p=realpathSync(resolve(root,path||'.'));
  if(!(p===root||p.startsWith(root+'/')||manager.store.one('SELECT id FROM claude_chat_uploads WHERE session_id=? AND path=?',id,p)))throw new HttpError(403,'文件不属于此会话工作区或附件');return p;};
 app.get('/api/claude-chat',()=>({sessions:service.list(),runs:manager.store.all("SELECT * FROM claude_chat_runs WHERE state IN ('starting','running','waiting','stopping')"),profiles:service.connections.list(),defaultProfileId:service.connections.defaultId()}));
 app.post('/api/claude-chat',req=>service.create(z.object({id:uuid,workspace_id:uuid,profile_id:z.string().min(1).max(100),title:z.string().trim().min(1).max(100).optional()}).strict().parse(req.body)));
 app.get<{Params:{id:string}}>('/api/claude-chat/:id/snapshot',req=>service.snapshot(req.params.id));
 app.get<{Params:{id:string}}>('/api/claude-chat/:id/pulse',req=>{const id=req.params.id,s=service.row(id),r=service.history.currentRun(id);return {revision:s.revision,runState:r?.state||null,cursor:Number(manager.store.one<{seq:number}>("SELECT COALESCE(MAX(seq),0) AS seq FROM events WHERE session_id=? AND type='claude_chat'",id)?.seq||0)};});
 app.get<{Params:{id:string}}>('/api/claude-chat/:id/metadata',async req=>{const s=service.row(req.params.id);return s.archived||!service.profileAvailable(s)?service.snapshot(req.params.id).metadata:(await service.ensure(req.params.id)).view.metadata;});
 app.get<{Params:{id:string};Querystring:{before?:string}}>('/api/claude-chat/:id/messages',req=>{service.row(req.params.id);const before=Number(req.query.before);if(!Number.isFinite(before))throw new HttpError(400,'缺少历史时间位置');const rows=manager.store.all<any>('SELECT data FROM claude_chat_messages WHERE session_id=? AND at<? ORDER BY at DESC,rowid DESC LIMIT 101',req.params.id,before);return {messages:rows.slice(0,100).reverse().map(x=>JSON.parse(x.data)),hasMore:rows.length>100};});
 app.patch<{Params:{id:string}}>('/api/claude-chat/:id',req=>service.update(req.params.id,z.object({revision:z.number().int().min(1),title:z.string().trim().min(1).max(100).optional(),archived:z.boolean().optional(),profile_id:z.string().min(1).max(100).optional(),model:z.string().max(200).optional(),effort:z.enum(['low','medium','high','xhigh','max','ultracode']).optional(),permission_mode:mode.optional(),bypass_confirmed:z.boolean().optional()}).strict().parse(req.body)));
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/settings',req=>{const b=z.object({operation_id:uuid,revision:z.number().int().min(1),profile_id:z.string().min(1).max(100).optional(),model:z.string().trim().max(200).optional(),effort:z.enum(['low','medium','high','xhigh','max','ultracode']).optional(),permission_mode:mode.optional(),bypass_confirmed:z.boolean().optional()}).strict().parse(req.body);return service.serial('send-admission',()=>service.serial(req.params.id,()=>service.nativeSettings.change(req.params.id,b)));});
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/send',async req=>{
  const b=z.object({operation_id:uuid,message:text.refine(v=>!!v.trim(),'请输入消息'),attachments:z.array(uuid).max(5).optional()}).strict().parse(req.body);
  return service.send(req.params.id,b);
 });
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/answer',req=>service.answer(req.params.id,z.object({operation_id:uuid,request_id:z.string().min(1).max(200),allow:z.boolean(),answers:z.record(z.string().max(2000),z.union([z.string().max(10000),z.array(z.string().max(10000)).max(20)])).optional(),content:z.record(z.string(),z.any()).optional(),message:z.string().max(2000).optional()}).strict().parse(req.body)));
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/stop',req=>service.stop(req.params.id,z.object({operation_id:uuid}).strict().parse(req.body).operation_id));
 app.get<{Params:{id:string};Querystring:{kind:string}}>('/api/claude-chat/:id/info',async req=>{const kind=z.enum(['mcp','context','commands']).parse(req.query.kind);return {kind,data:await(await service.ensure(req.params.id)).driver.info(kind)};});
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/worker/stop',req=>{const b=z.object({operation_id:uuid,confirmed:z.literal(true)}).strict().parse(req.body);return service.stopWorker(req.params.id,b.operation_id);});
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/tasks/stop',async req=>{const b=z.object({task_id:z.string().min(1).max(200)}).strict().parse(req.body),r=service.runtimes.get(req.params.id);if(!r||!r.view.tasks.some(t=>t.id===b.task_id&&t.state==='running'))throw new HttpError(409,'任务已结束或不属于此会话');return service.stopTask(req.params.id,b.task_id);});
 app.post<{Params:{id:string}}>('/api/claude-chat/:id/uploads',async req=>{service.row(req.params.id);const part=await req.file();if(!part)throw new HttpError(400,'请选择附件');const data=await part.toBuffer();service.assertAvailable(req.params.id);if(service.row(req.params.id).archived)throw new HttpError(409,'归档会话只读，请先恢复');if(part.file.truncated)throw new HttpError(413,'附件不能超过 8 MB');const id=uid(),name=basename(part.filename||'file').replace(/[\x00-\x1f\\/]/g,'_').slice(0,150),dir=join(manager.config.dataDir,'claude-chat-uploads',req.params.id);mkdirSync(dir,{recursive:true,mode:0o700});const path=join(dir,id+'-'+name);writeFileSync(path,data,{mode:0o600,flag:'wx'});let type=mime(name);if(type.startsWith('image/')){const valid=type==='image/png'?data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):type==='image/jpeg'?data[0]===255&&data[1]===216:type==='image/webp'?data.subarray(0,4).toString()==='RIFF'&&data.subarray(8,12).toString()==='WEBP':/^GIF8[79]a/.test(data.subarray(0,6).toString());if(!valid)type='application/octet-stream';}manager.store.exec('INSERT INTO claude_chat_uploads VALUES(?,?,?,?,?,?)',id,req.params.id,path,name,type,data.length);return {id,name,mime:type,size:data.length};});
 app.get<{Params:{id:string;upload:string}}>('/api/claude-chat/:id/uploads/:upload',(req,reply)=>{service.row(req.params.id);const f=manager.store.one<any>('SELECT * FROM claude_chat_uploads WHERE id=? AND session_id=?',req.params.upload,req.params.id);if(!f)throw new HttpError(404,'附件不存在');return reply.type(f.mime).header('Content-Disposition',`${f.mime.startsWith('image/')?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`).send(createReadStream(f.path));});
 app.get<{Params:{id:string};Querystring:{path:string}}>('/api/claude-chat/:id/file',(req,reply)=>{if(!req.query.path)throw new HttpError(400,'缺少文件路径');const p=pathFor(req.params.id,req.query.path),s=statSync(p);if(!s.isFile()||s.size>32*1024*1024)throw new HttpError(400,'文件不能超过 32 MB');const type=mime(p);return reply.type(type).header('Content-Disposition',`${type.startsWith('image/')?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(basename(p))}`).send(createReadStream(p));});
 app.get<{Params:{id:string};Querystring:{path?:string}}>('/api/claude-chat/:id/files',req=>{const p=pathFor(req.params.id,req.query.path||'.');if(!statSync(p).isDirectory())throw new HttpError(400,'请选择目录');const all=readdirSync(p,{withFileTypes:true}).filter(x=>!x.name.startsWith('.')).sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name));return {path:p,entries:all.slice(0,200).map(f=>({name:f.name,path:join(p,f.name),directory:f.isDirectory()})),truncated:all.length>200};});
 app.get<{Params:{id:string};Querystring:{cursor?:string}}>('/api/claude-chat/:id/events',(req,reply)=>{
  service.row(req.params.id);let last=Number(req.headers['last-event-id']||req.query.cursor||0);if(!Number.isSafeInteger(last)||last<0)throw new HttpError(400,'事件位置无效');
  const events=manager.events;events.flush();reply.hijack();reply.raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});reply.raw.write(': connected\n\n');
  const send=(e:any)=>{if(e.session_id!==req.params.id||e.type!=='claude_chat'||e.seq<=last||reply.raw.destroyed)return;if(reply.raw.writableLength>1024*1024){reply.raw.end();return;}last=e.seq;reply.raw.write(`id: ${e.seq}\nevent: update\ndata: ${JSON.stringify(e)}\n\n`);};
  const rows=manager.store.all<any>("SELECT * FROM events WHERE session_id=? AND type='claude_chat' AND seq>? ORDER BY seq LIMIT 501",req.params.id,last);
  if(rows.length>500||last>manager.store.cursor()){reply.raw.write('event: reset\ndata: {}\n\n');reply.raw.end();return;}
  for(const row of rows)send({...row,data:JSON.parse(row.data)});events.on('event',send);
  const timer=setInterval(()=>{try{auth.device(req);reply.raw.write('event: heartbeat\ndata: {}\n\n');}catch{reply.raw.end();}},15000);timer.unref();reply.raw.on('close',()=>{clearInterval(timer);events.off('event',send);});
 });
 return service;
}
