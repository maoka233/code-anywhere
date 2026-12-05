import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {createReadStream,realpathSync,statSync} from 'node:fs';
import {basename,extname,resolve,sep} from 'node:path';
import {AgyChats} from './agy-chat.js';
import {HttpError,type Manager} from './manager.js';
import type {AgyDriverFactory} from './agy-driver.js';

import {agyLaunchSchema} from '../shared/agy-controls.js';
import {registerAgyControls} from './agy-controls.js';
import {agySessionPaths} from './agy-workspace.js';
const uuid=z.string().uuid(),idParams=z.object({id:uuid});
const effort=z.enum(['auto','low','medium','high','xhigh','max']);
const permission=z.enum(['native','confirm','bypass']);
const mutation=z.object({revision:z.number().int().min(1),title:z.string().trim().min(1).max(100).optional(),archived:z.boolean().optional(),model:z.string().trim().max(200).regex(/^[a-zA-Z0-9_.:/-]*$/,'模型编号含有不支持的字符').optional(),effort:effort.optional(),permission_mode:permission.optional(),bypass_confirmed:z.boolean().optional(),launch:agyLaunchSchema.optional()}).strict();
export function registerAgyChats(app:FastifyInstance,manager:Manager,factory?:AgyDriverFactory):AgyChats {
  const service=new AgyChats(manager.config,manager.store,manager.events,manager,factory);
  if(!factory)service.accounts.monitor.start();
  const attachmentSession=(id:string)=>{const row=service.row(id);manager.store.assertWorkspaceMutable(row.workspace_id);if(row.archived)throw new HttpError(409,'归档会话只读，请先恢复');service.nativeUndo.assertMutable(id);return row;};
  app.post<{Params:{id:string};Querystring:{upload_id?:string}}>('/api/agy-chat/:id/uploads',async req=>{
    const {id}=idParams.parse(req.params),uploadId=req.query.upload_id?uuid.parse(req.query.upload_id):randomUUID();attachmentSession(id);
    const part=await req.file();if(!part)throw new HttpError(400,'请选择附件');const bytes=await part.toBuffer();if(part.file.truncated)throw new HttpError(413,'附件不能超过 8 MB');
    attachmentSession(id);return service.attachments.upload(id,uploadId,part.filename||'attachment',part.mimetype||'',bytes);
  });
  app.get<{Params:{id:string;upload:string}}>('/api/agy-chat/:id/uploads/:upload/metadata',req=>{const id=uuid.parse(req.params.id),upload=uuid.parse(req.params.upload);service.row(id);const row=service.attachments.row(id,upload);service.attachments.bytes(row);return service.attachments.public(row);});
  app.get<{Params:{id:string;upload:string}}>('/api/agy-chat/:id/uploads/:upload',(req,reply)=>{
    const id=uuid.parse(req.params.id),upload=uuid.parse(req.params.upload);service.row(id);const row=service.attachments.row(id,upload),bytes=service.attachments.bytes(row);
    return reply.type(row.mime).header('Content-Disposition',`${row.mime.startsWith('image/')?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`).header('Cache-Control','no-store').send(bytes);
  });
  app.delete<{Params:{id:string;upload:string}}>('/api/agy-chat/:id/uploads/:upload',req=>{
    const id=uuid.parse(req.params.id),upload=uuid.parse(req.params.upload);attachmentSession(id);return service.attachments.discard(id,upload);
  });
  app.get('/api/agy/status',()=>service.status(true));
  app.get('/api/agy/accounts',()=>({accounts:service.accounts.list()}));
  app.get('/api/agy/accounts/login',req=>({login:service.accounts.oauth.latest((req as any).device.id)}));
  app.get<{Params:{login:string}}>('/api/agy/accounts/login/:login',req=>service.accounts.oauth.status(uuid.parse(req.params.login),(req as any).device.id));
  app.post('/api/agy/accounts/login',req=>{const b=z.object({label:z.string().trim().min(1).max(80).default('新账号'),operation_id:uuid.optional(),flow_version:z.literal(2).optional()}).strict().parse(req.body||{});if(b.flow_version!==2)throw new HttpError(409,'登录界面已更新，请刷新页面后重新获取链接。');return service.accounts.startLogin(b.label,(req as any).device.id,b.operation_id);});
  app.post('/api/agy/accounts/login/complete',req=>{const b=z.object({login_id:uuid,code:z.string().trim().min(4).max(8192),flow_version:z.literal(2).optional()}).strict().parse(req.body);if(b.flow_version!==2)throw new HttpError(409,'登录界面已更新，请刷新页面后继续。本次授权码尚未提交。');return service.accounts.submit(b.login_id,b.code,(req as any).device.id)});
  app.post<{Params:{account:string}}>('/api/agy/accounts/:account/native-login',req=>{const b=z.object({operation_id:uuid,flow_version:z.literal(2)}).strict().parse(req.body);return service.accounts.completeNativeLogin(uuid.parse(req.params.account),(req as any).device.id,b.operation_id);});
  app.post('/api/agy/accounts/login/cancel',req=>service.accounts.cancel(z.object({login_id:uuid}).strict().parse(req.body).login_id,(req as any).device.id));
  app.post<{Params:{account:string}}>('/api/agy/accounts/:account/refresh',req=>service.accounts.refresh(uuid.parse(req.params.account)));
  app.post<{Params:{account:string}}>('/api/agy/accounts/:account/refresh-token',(req,reply)=>{z.object({}).strict().parse(req.body||{});return reply.header('Cache-Control','no-store').send({refreshToken:service.accounts.refreshToken(uuid.parse(req.params.account))});});
  app.patch<{Params:{account:string}}>('/api/agy/accounts/:account',req=>service.accounts.update(uuid.parse(req.params.account),z.object({label:z.string().trim().min(1).max(80).optional(),enabled:z.boolean().optional(),priority:z.number().int().min(0).max(10000).optional()}).strict().parse(req.body)));
  app.delete<{Params:{account:string}}>('/api/agy/accounts/:account',req=>service.accounts.remove(uuid.parse(req.params.account)));
  app.get('/api/agy-chat',()=>({sessions:service.list(),cursor:manager.store.cursor(),runs:manager.store.all("SELECT * FROM agy_chat_runs WHERE state IN ('starting','running','waiting','stopping')")}));
  app.post('/api/agy-chat',req=>service.create(z.object({id:uuid,workspace_id:uuid,title:z.string().trim().min(1).max(100).optional()}).strict().parse(req.body)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/snapshot',req=>service.snapshot(idParams.parse(req.params).id));
  const nativeMode=z.enum(['conversation','conversation-files']);
  const nativeUndoBody=z.object({operation_id:uuid,contract:z.literal('native-direct-v1'),target:z.string().min(1).max(240),expected_revision:z.string().regex(/^[a-f0-9]{64}$/),mode:nativeMode,files_confirmed:z.boolean().optional()}).strict();
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/native-history',req=>service.nativeUndo.points(uuid.parse(req.params.id)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/native-rewind-preview',req=>{const b=z.object({target:z.string().min(1).max(240),mode:nativeMode}).strict().parse(req.body);return service.nativeUndo.preview(uuid.parse(req.params.id),b.target,b.mode);});
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/native-rewind',req=>service.nativeUndo.rewind(uuid.parse(req.params.id),nativeUndoBody.parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/native-undo-reconcile',req=>service.nativeUndo.reconcile(uuid.parse(req.params.id),z.object({operation_id:uuid}).strict().parse(req.body).operation_id));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/native-backup-preview',req=>{const b=z.object({backup_id:uuid,mode:nativeMode,recovery_operation_id:uuid.optional()}).strict().parse(req.body);return service.nativeUndo.previewRestore(uuid.parse(req.params.id),b.backup_id,b.mode,b.recovery_operation_id);});
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/native-backup-restore',req=>service.nativeUndo.restore(uuid.parse(req.params.id),nativeUndoBody.omit({target:true}).extend({backup_id:uuid,recovery_operation_id:uuid.optional()}).strict().parse(req.body)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/history',req=>service.history.points(uuid.parse(req.params.id)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/history/versions',req=>({versions:service.history.versions(uuid.parse(req.params.id))}));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/rewind-preview',req=>service.history.preview(uuid.parse(req.params.id),z.object({target:z.string().min(1).max(240)}).strict().parse(req.body).target));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/rewind',req=>service.history.rewind(uuid.parse(req.params.id),z.object({operation_id:uuid,target:z.string().min(1).max(240),expected_revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/history/switch',req=>service.history.switchVersion(uuid.parse(req.params.id),z.object({operation_id:uuid,version_id:uuid,revision:z.number().int().positive()}).strict().parse(req.body)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/model-controls',req=>service.modelControl(uuid.parse(req.params.id)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/pulse',req=>service.pulse(idParams.parse(req.params).id));
  app.get<{Params:{id:string};Querystring:{before?:string;before_id?:string}}>('/api/agy-chat/:id/messages',req=>{
    const id=idParams.parse(req.params).id;service.row(id);
    const before=z.coerce.number().int().positive().parse(req.query.before),beforeId=z.string().max(400).parse(req.query.before_id||'');
    const anchor=manager.store.one<{rowid:number}>('SELECT rowid FROM agy_chat_messages WHERE session_id=? AND id=?',id,beforeId);
    if(!anchor)throw new HttpError(409,'历史位置已变化，请刷新会话');
    const rows=manager.store.all<{data:string}>('SELECT data FROM agy_chat_messages WHERE session_id=? AND rowid<? ORDER BY rowid DESC LIMIT 101',id,anchor.rowid);
    return {messages:rows.slice(0,100).reverse().map(x=>JSON.parse(x.data)),hasMore:rows.length>100};
  });
  app.get<{Params:{id:string;operation:string}}>('/api/agy-chat/:id/operations/:operation',req=>service.operation(uuid.parse(req.params.id),uuid.parse(req.params.operation)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/send',req=>service.send(uuid.parse(req.params.id),z.object({operation_id:uuid,message:z.string().trim().max(64000),attachments:z.array(uuid).max(5).optional()}).strict().refine(b=>!!b.message||!!b.attachments?.length,'请输入消息或选择附件').parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/prepare-route',req=>service.prepareRoute(uuid.parse(req.params.id),z.object({operation_id:uuid,revision:z.number().int().positive()}).strict().parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/account',req=>service.switchAccount(uuid.parse(req.params.id),z.object({operation_id:uuid,account_id:z.union([uuid,z.null()])}).strict().parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/steer',req=>service.steer(uuid.parse(req.params.id),z.object({operation_id:uuid,message:z.string().trim().min(1).max(16000)}).strict().parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/subagent',req=>service.subagent(uuid.parse(req.params.id),z.object({operation_id:uuid,conversation_id:z.string().min(1).max(160),action:z.enum(['message','kill']),message:z.string().trim().min(1).max(16000).optional()}).strict().parse(req.body)));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/stop',req=>service.stop(uuid.parse(req.params.id),z.object({operation_id:uuid}).strict().parse(req.body).operation_id));
  app.post<{Params:{id:string}}>('/api/agy-chat/:id/answer',req=>service.answer(uuid.parse(req.params.id),z.object({operation_id:uuid,request_id:z.string().regex(/^[a-f0-9]{64}$/),allow:z.boolean(),answers:z.record(z.string(),z.union([z.string().max(8000),z.array(z.string().max(2000)).max(20)])).optional(),message:z.string().max(16000).optional()}).strict().parse(req.body)));
  app.patch<{Params:{id:string}}>('/api/agy-chat/:id',req=>service.update(uuid.parse(req.params.id),mutation.parse(req.body)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/delete-preview',req=>service.preview(uuid.parse(req.params.id)));
  app.delete<{Params:{id:string}}>('/api/agy-chat/:id',req=>service.remove(uuid.parse(req.params.id),z.object({operation_id:uuid,expected_revision:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict().parse(req.body)));
  app.get<{Params:{id:string}}>('/api/agy-chat/:id/transcript',(req,reply)=>{
    const id=uuid.parse(req.params.id),session=service.row(id);service.snapshot(id);
    const messages=manager.store.all<{data:string}>('SELECT data FROM agy_chat_messages WHERE session_id=? ORDER BY rowid',id);
    return reply.type('application/x-ndjson').header('Content-Disposition',`attachment; filename="agy-${id}-view.jsonl"`).send(JSON.stringify({type:'pi_anywhere_projection',engine:'agy',native_id:session.native_id,notice:'This exports the UI projection; native agy history remains owned by agy.'})+'\n'+messages.map(x=>x.data).join('\n')+'\n');
  });
  app.get<{Params:{id:string};Querystring:{path?:string}}>('/api/agy-chat/:id/file',(req,reply)=>{
    const session=service.row(uuid.parse(req.params.id)),value=z.string().min(1).max(4000).parse(req.query.path),root=realpathSync(manager.store.workspace(session.workspace_id)!.path);
    let file:string;try{file=realpathSync(resolve(root,value));}catch{throw new HttpError(404,'文件不存在');}
    if(!agySessionPaths(manager.store,session.id).some(dir=>{const allowed=realpathSync(dir);return file===allowed||file.startsWith(allowed+sep);}))throw new HttpError(403,'文件不属于当前工作区');
    const stat=statSync(file);if(!stat.isFile()||stat.size>32*1024*1024)throw new HttpError(400,'文件不是普通文件或超过 32 MB');
    const mime:Record<string,string>={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.txt':'text/plain','.md':'text/plain','.json':'application/json'};
    const type=mime[extname(file).toLowerCase()]||'application/octet-stream';
    return reply.type(type).header('Content-Disposition',`${type.startsWith('image/')?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(basename(file))}`).send(createReadStream(file));
  });
  registerAgyControls(app,service);
  return service;
}
