import {networkPolicy} from './network.js';
import {matchesUiEngine,uiEventBacklog,type UiEventEngine} from './ui-event-scope.js';
import type {PiPulse} from '../shared/pi-live-sync.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import {registerClaudeChats} from './claude-chat-routes.js';
import {registerAgyChats} from './agy-routes.js';
import type {AgyDriverFactory} from './agy-driver.js';
import {importRetiredClaudeHistory} from './claude-history-import.js';
import type {DriverFactory} from './claude-chat-driver.js';
import { z, ZodError } from 'zod';
import { join, resolve, basename, sep } from 'node:path';
import { existsSync, realpathSync, createReadStream, writeFileSync, mkdirSync } from 'node:fs';
import { type Config, loadConfig, readJson, atomicJson, readPiVersion } from './config.js';
import { Store, uid } from './store.js';
import { Events } from './events.js';
import { Manager, HttpError, type RpcFactory } from './manager.js';
import { Auth, COOKIE, newPairCode } from './auth.js';
import { activeStates,type Run } from '../shared/types.js';
import { parsePairingCode } from '../shared/pairing.js';
import { registerRevisions } from './revisions.js';
import { registerSessionDeletion } from './session-deletion.js';
import {registerWorkspaceManagement} from './workspace-management.js';
import {ensureWorkspaceDirectory} from './workspace-directory.js';
import {registerOutputMedia} from './output-media.js';
import {publicEntry,OriginMismatchError} from './entry-origin.js';
const cmdSchema=z.object({operation_id:z.string().min(8).max(120),type:z.enum(['prompt','steer','follow_up','stop','clear_queue','ui_response']),message:z.string().max(64000).optional(),attachments:z.array(z.string().uuid()).max(5).optional(),request_id:z.string().max(200).optional(),value:z.string().max(64000).optional(),confirmed:z.boolean().optional(),cancelled:z.boolean().optional()}).strict();
export function inside(root:string,path:string){return path===root||path.startsWith(root.endsWith(sep)?root:root+sep);}
export function imageMime(buf:Buffer):string|undefined{if(buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';if(buf[0]===255&&buf[1]===216&&buf[2]===255)return 'image/jpeg';if(buf.subarray(0,4).toString()==='RIFF'&&buf.subarray(8,12).toString()==='WEBP')return 'image/webp';if(['GIF87a','GIF89a'].includes(buf.subarray(0,6).toString()))return 'image/gif';}
export async function createApp(overrides:Partial<Config>={},factory?:RpcFactory,chatFactory?:DriverFactory,agyFactory?:AgyDriverFactory){
  const config=loadConfig(overrides),store=new Store(config.dataDir),events=new Events(store),manager=new Manager(config,store,events,factory),auth=new Auth(store,config);
  const app=Fastify({logger:false,bodyLimit:1000000,forceCloseConnections:true,requestTimeout:30000});
  await app.register(cookie);
  await app.register(multipart,{limits:{fileSize:8*1024*1024,files:1,fields:2,parts:3}});
  if(!store.workspaces().length&&!store.one('SELECT id FROM deleted_workspaces LIMIT 1'))store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',uid(),'日常助手',realpathSync(join(config.dataDir,'daily')),Date.now());
  app.setErrorHandler((error,req,reply)=>{const e=error as any;const code=e instanceof ZodError?400:(e.statusCode||500);reply.code(code).send({...e instanceof OriginMismatchError?{code:e.code,publicOrigin:e.publicOrigin}:{},error:code>=500?'服务执行异常：'+String(e.message||'unknown').slice(0,1000):e instanceof ZodError?e.issues.map((x:any)=>x.message).join('；'):e.message});});
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY');
    reply.header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
    const entry=publicEntry(req,config);
    if(entry.redirect)return reply.code(308).header('Location',entry.redirect).header('Cache-Control','no-store').send();
    if(entry.matches&&!entry.https&&!['GET','HEAD','OPTIONS'].includes(req.method))throw new OriginMismatchError(config.publicOrigin,config.publicOrigin.replace(/^https:/,'http:'));
    if(entry.https)reply.header('Strict-Transport-Security','max-age=31536000');
    const rawPath=req.url.split('?')[0];
    if(/%(?:2f|5c|2e|25)/i.test(rawPath)||rawPath.includes('\\')||rawPath.split('/').some(x=>x==='..'||x==='.'))throw new HttpError(400,'不支持非规范路径');
    if(req.url.startsWith('/api/')){
      reply.header('Cache-Control','no-store');auth.origin(req);
      if(!['/api/pair','/api/health'].includes(req.url.split('?')[0]))(req as any).device=auth.device(req);
    }
  });
  app.get('/api/health',()=>({ok:true,product:'Pi Anywhere',version:'0.1.0',engine:'pi-rpc',features:{clientConnectionRecovery:'quiet-resume-v1',eventStreamScope:'engine-v1',serviceWorkerUpdate:'content-version-no-store-v1',sessionConcurrency:'independent-session-v1',antigravityHistoryConflictRecovery:'verified-prefix-archive-v1',antigravityFunctions:'native-controls-v1',antigravityAccountContinuity:'native-fork-v1',antigravitySubagentContinuity:'shared-native-v1',antigravitySeamlessContinuity:'verified-input-v2',antigravityNativeUndo:'same-id-preview-v1',antigravityTurnResults:'native-window-v1',antigravityRecoveredTurns:'terminal-proof-v1',antigravityRecoveredTransport:'native-model-eof-v1',antigravityAnswerPresentation:'per-attempt-v1',antigravityHistoryMapping:'native-anchors-prefix-v2',antigravityHistoryCompatibility:'auto-native-probe-v1',antigravityAttachmentCompatibility:'auto-native-probe-v1',antigravityStructuredChat:'official-stream-v1',antigravityHookBridge:'v1',inlineMessageVersions:true,answerOnlyRegeneration:true,taskLiveness:'phase-aware-v1',workspaceManagement:'atomic-v1',workspaceCreation:'ensure-directory-v1',antigravityAttachments:'native-hook-media-v1',claudeBackgroundLifecycle:'owned-process-v1',piModelContinuity:'context-projection-v1',modelLifecycleDeletion:'session-preserved-v1',providerResponseEvidence:true,repeatedOutputWarning:true,claudeNativeSettings:'v1',claudeNativeTerminal:false,claudeStructuredChat:'v1',claudeManagedConnections:'v2',claudeRewind:'native-v1',claudeMessageTimes:'evidence-v1'}}));
  app.post('/api/pair',async(req,reply)=>{
    const body=z.object({code:z.string().min(1).max(2048),name:z.string().max(80).optional()}).parse(req.body);
    let code:string;try{code=parsePairingCode(body.code);}catch(e){throw new HttpError(400,(e as Error).message);}
    const result=auth.pair(req,code,body.name||'我的设备');
    reply.setCookie(COOKIE,result.token,{httpOnly:true,sameSite:'strict',secure:req.headers['x-forwarded-proto']==='https'||req.protocol==='https',path:'/',maxAge:90*86400});return {ok:true,device_id:result.id};
  });
  app.get('/api/network',()=>networkPolicy());
  app.get('/api/me',req=>({device:(req as any).device,version:'0.1.0',piVersion:readPiVersion(config),host:'Mac',dataDir:config.dataDir,publicOrigin:config.publicOrigin}));
  app.post('/api/pairing',()=>newPairCode(store,config));
  app.get('/api/devices',()=>store.all('SELECT id,name,created_at,last_seen,expires_at FROM devices ORDER BY created_at DESC'));
  app.delete<{Params:{id:string}}>('/api/devices/:id',req=>{store.exec('DELETE FROM devices WHERE id=?',req.params.id);return {ok:true};});
  app.post('/api/logout',(req,reply)=>{store.exec('DELETE FROM devices WHERE id=?',(req as any).device.id);reply.clearCookie(COOKIE,{path:'/'});return {ok:true};});
  app.get('/api/workspaces',()=>store.workspaces());
  app.post('/api/workspaces',req=>{
    const b=z.object({name:z.string().trim().min(1).max(80),path:z.string().min(1).max(2000)}).parse(req.body);
    const path=ensureWorkspaceDirectory(b.path);
    const existing=store.one<any>('SELECT * FROM workspaces WHERE path=?',path);if(existing){store.assertWorkspaceMutable(existing.id);return existing;}
    const id=uid();store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',id,b.name,path,Date.now());events.publish(null,null,'workspaces_changed',{},true);return store.workspace(id);
  });
  app.get<{Querystring:{archived?:string}}>('/api/sessions',req=>({counts:store.sessionCounts(),sessions:store.sessions(req.query.archived==='true'),runs:store.runs().filter(r=>activeStates.includes(r.state))}));
  app.post('/api/sessions',req=>{
    const b=z.object({id:z.string().uuid().optional(),workspace_id:z.string().uuid(),title:z.string().max(100).optional()}).parse(req.body);
    store.assertWorkspaceMutable(b.workspace_id);
    const id=b.id||uid();if(store.one('SELECT id FROM deleted_sessions WHERE id=?',id))throw new HttpError(410,'这个会话已删除，请创建新的会话');const previous=store.session(id);if(previous){if(previous.workspace_id!==b.workspace_id)throw new HttpError(409,'会话编号已被另一个工作区使用');return previous;}
    const now=Date.now();store.exec('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?)',id,b.workspace_id,b.title||'新对话',join(config.dataDir,'sessions',id+'.jsonl'),config.defaultProvider,config.defaultModel,config.defaultThinking,0,now,now);events.publish(id,null,'sessions_changed',{},true);return store.session(id);
  });
  app.patch<{Params:{id:string}}>('/api/sessions/:id',async req=>manager.serial(req.params.id,async()=>{
    const s=manager.session(req.params.id),b=z.object({title:z.string().trim().min(1).max(100).optional(),archived:z.boolean().optional()}).parse(req.body);
    store.assertWorkspaceMutable(s.workspace_id);
    if(b.archived&&manager.currentRun(s.id))throw new HttpError(409,'请先停止任务，再归档会话');
    store.exec('UPDATE sessions SET title=?,archived=?,updated_at=? WHERE id=?',b.title||s.title,b.archived===undefined?s.archived:Number(b.archived),Date.now(),s.id);
    if(b.title&&manager.runtimes.get(s.id)?.rpc.alive)await manager.runtimes.get(s.id)!.rpc.request('set_session_name',{name:b.title});
    events.publish(s.id,null,'sessions_changed',{},true);return store.session(s.id);
  }));
  app.get<{Params:{id:string}}>('/api/sessions/:id/snapshot',req=>manager.snapshot(req.params.id));
  app.get<{Params:{id:string}}>('/api/sessions/:id/pulse',req=>{
    const session=manager.session(req.params.id);events.flush();
    const latest=store.one<{id:string;state:Run['state']}>('SELECT id,state FROM runs WHERE session_id=? ORDER BY created_at DESC LIMIT 1',session.id);
    const pulse:PiPulse={sessionId:session.id,cursor:Number(store.one<{seq:number}>('SELECT COALESCE(MAX(seq),0) AS seq FROM events WHERE session_id=?',session.id)?.seq||0),sessionUpdatedAt:session.updated_at,latestRunId:latest?.id||null,latestRunState:latest?.state||null};
    return pulse;
  });
  app.get<{Params:{id:string}}>('/api/sessions/:id/models',req=>manager.metadata(req.params.id));
  app.post<{Params:{id:string}}>('/api/sessions/:id/model',req=>{const b=z.object({provider:z.string().min(1).max(100),model:z.string().min(1).max(200),thinking:z.string().max(30).optional(),expected:z.object({provider:z.string().max(100),model:z.string().max(200)}).optional()}).parse(req.body);return manager.setModel(req.params.id,b.provider,b.model,b.thinking,b.expected);});
  app.post<{Params:{id:string}}>('/api/sessions/:id/commands',req=>manager.command(req.params.id,cmdSchema.parse(req.body)));
  app.get<{Params:{id:string}}>('/api/sessions/:id/transcript',(req,reply)=>{const s=manager.session(req.params.id);if(!existsSync(s.pi_path))throw new HttpError(404,'这个会话还没有原生记录');return reply.header('Content-Disposition',`attachment; filename="${s.id}.jsonl"`).type('application/x-ndjson').send(createReadStream(s.pi_path));});
  app.post<{Params:{id:string}}>('/api/sessions/:id/uploads',async req=>{
    manager.session(req.params.id);const part=await req.file();if(!part)throw new HttpError(400,'请选择一个文件');
    const buffer=await part.toBuffer();store.assertWorkspaceMutable(manager.session(req.params.id).workspace_id);if(part.file.truncated)throw new HttpError(413,'附件不能超过 8 MB');
    const name=basename(part.filename||'attachment').replace(/[\x00-\x1f\\/]/g,'_').slice(0,180)||'attachment';
    const id=uid(),dir=join(config.dataDir,'uploads',id);mkdirSync(dir,{mode:0o700});const path=join(dir,name);
    writeFileSync(path,buffer,{mode:0o600});const mime=imageMime(buffer)||(part.mimetype.startsWith('text/')?'text/plain':'application/octet-stream');
    store.exec('INSERT INTO uploads VALUES(?,?,?,?,?,?,?)',id,req.params.id,name,path,mime,buffer.length,Date.now());return {id,name,mime,size:buffer.length};
  });
  app.get<{Params:{id:string}}>('/api/uploads/:id',(req,reply)=>{const f=store.one<any>('SELECT * FROM uploads WHERE id=?',req.params.id);if(!f)throw new HttpError(404,'附件不存在');return reply.header('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`).type(f.mime).send(createReadStream(f.path));});
  registerOutputMedia(app,manager);
  app.get<{Querystring:{cursor?:string;engine?:UiEventEngine}}>('/api/events',(req,reply)=>{
    const engine=z.enum(['pi','agy']).optional().parse(req.query.engine);
    const cursor=Number(req.headers['last-event-id']||req.query.cursor||0);if(!Number.isSafeInteger(cursor)||cursor<0)throw new HttpError(400,'无效的事件游标');
    if(events.listenerCount('event')>=100)throw new HttpError(429,'打开的连接过多，请关闭一些页面');
    reply.hijack();reply.raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});reply.raw.write(': connected\n\n');
    events.flush();const max=store.cursor(),min=Number(store.one<any>('SELECT COALESCE(MIN(seq),0) AS seq FROM events')?.seq||0);
    if(cursor>max||cursor&&cursor<min-1){reply.raw.write('event: reset\ndata: {}\n\n');reply.raw.end();return;}
    let last=cursor;const send=(event:any)=>{if(event.seq<=last||reply.raw.destroyed||reply.raw.writableEnded||!matchesUiEngine(event.type,engine))return;if(reply.raw.writableLength>1024*1024){reply.raw.end();return;}last=event.seq;reply.raw.write(`id: ${event.seq}\nevent: update\ndata: ${JSON.stringify(event)}\n\n`);};
    const backlog=uiEventBacklog(store,cursor,2001,engine);if(backlog.length>2000){reply.raw.write('event: reset\ndata: {}\n\n');reply.raw.end();return;}
    for(const event of backlog)send(event);if(reply.raw.destroyed||reply.raw.writableEnded)return;events.on('event',send);
    // This checkpoint follows every prior relevant update in the same ordered
    // response. It advances only the browser's transport cursor, never a view.
    const beat=()=>{try{auth.device(req);events.flush();if(reply.raw.destroyed||reply.raw.writableEnded)return;if(reply.raw.writableLength>1024*1024){reply.raw.end();return;}last=Math.max(last,store.cursor());reply.raw.write(`id: ${last}\nevent: heartbeat\ndata: ${JSON.stringify({at:Date.now(),cursor:last})}\n\n`);}catch{reply.raw.end();}};
    beat();const heartbeat=setInterval(beat,15000);heartbeat.unref();
    reply.raw.on('close',()=>{clearInterval(heartbeat);events.off('event',send);});
  });
  const {registerProviders}=await import('./providers.js');
  registerProviders(app,config,store,manager,events);
  registerRevisions(app,manager);
  registerSessionDeletion(app,manager);
  const claudeChats=registerClaudeChats(app,manager,auth,chatFactory);
  await importRetiredClaudeHistory(claudeChats);
  const agyChats=registerAgyChats(app,manager,agyFactory);
  const workspaceManagement=registerWorkspaceManagement(app,manager,claudeChats,agyChats);
  app.get('/claude/terminal',(_req,reply)=>reply.code(308).header('Location','/claude').send());
  const webRoot=join(config.root,'dist','web');
  if(existsSync(webRoot))await app.register(fastifyStatic,{root:webRoot,index:'index.html',setHeaders:(res,path)=>{if(path.endsWith('sw.js')){res.header('Cache-Control','no-store, max-age=0, must-revalidate');res.header('Cloudflare-CDN-Cache-Control','no-store');}else if(path.endsWith('index.html')||path.endsWith('appearance-init.js'))res.header('Cache-Control','no-cache');else if(path.includes('/assets/')&&/-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/.test(path))res.header('Cache-Control','public, max-age=31536000, immutable');}});
  app.setNotFoundHandler((req,reply)=>{if(req.url.startsWith('/api/'))return reply.code(404).send({error:'接口不存在'});if(existsSync(webRoot))return reply.sendFile('index.html');return reply.code(503).send('UI has not been built. Run npm run build.');});
  app.addHook('onClose',async()=>{await agyChats.close();await claudeChats.close();await manager.close();events.close();store.close();});
  return {app,store,events,manager,config,auth,claudeChats,agyChats,workspaceManagement};
}
