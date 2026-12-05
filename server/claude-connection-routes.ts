import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {ClaudeChats} from './claude-chat.js';
import {HttpError} from './manager.js';
export function registerClaudeConnections(app:FastifyInstance,service:ClaudeChats){
 const connections=service.connections;
 app.get('/api/claude/profiles',()=>connections.list());
 app.get('/api/claude/profile-state',()=>({profiles:connections.list(),defaultProfileId:connections.defaultId(),importable:connections.importable()}));
 app.post('/api/claude/profiles',async req=>{
  const id=(req.body as any)?.id;
  const affected=id?service.list().filter(s=>s.profile_id===id):[];
  if(affected.some(s=>service.active(s.id)||service.runtimes.get(s.id)?.view.tasks.some(t=>t.state==='running')))throw new HttpError(409,'这个上游仍有任务在执行，请结束后再编辑；设置未改变');
  const result=connections.save(req.body);
  for(const s of affected){const r=service.runtimes.get(s.id);if(r)await service.release(s.id,r);service.store.exec('UPDATE claude_chats SET profile_name=?,revision=revision+1 WHERE id=?',result.name,s.id);}
  return result;
 });
 app.post('/api/claude/profiles/default',req=>connections.setDefault(z.object({id:z.string().uuid()}).strict().parse(req.body).id));
 app.post('/api/claude/profiles/import',req=>{const b=z.object({name:z.string().min(1).max(100),makeDefault:z.boolean().default(false)}).strict().parse(req.body);return connections.importFromPi(b.name,b.makeDefault);});
 app.delete<{Params:{id:string}}>('/api/claude/profiles/:id',async req=>{
  const affected=service.list().filter(s=>s.profile_id===req.params.id);
  if(affected.some(s=>service.active(s.id)||service.background(s.id)))throw new HttpError(409,'这个上游仍有任务在执行，请结束后再删除；设置未改变');
  for(const s of affected){const r=service.runtimes.get(s.id);if(r)await service.release(s.id,r);}
  connections.remove(req.params.id);
  service.events.publish(null,null,'claude_sessions_changed',{profilesChanged:true},true);
  return {deleted:true,defaultProfileId:connections.defaultId()};
 });
}
