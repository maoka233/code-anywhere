import type {ClaudeChats} from './claude-chat.js';
import {HttpError} from './manager.js';
import type {ChatSession} from '../shared/claude-chat.js';
import {isEffort,isPermission,effortUnavailable,nativeSettingCommand,type NativeSettingsChange} from '../shared/claude-native-settings.js';

/** All calls hold send-admission. Native control acknowledgement comes before
 * committing the app's settings. No prompt is generated to change settings. */
export class ClaudeNativeSettings {
 constructor(readonly service:ClaudeChats){
  service.store.db.exec('CREATE TABLE IF NOT EXISTS claude_model_preferences(profile_id TEXT NOT NULL,model TEXT NOT NULL,effort TEXT NOT NULL,PRIMARY KEY(profile_id,model))');
  // Old empty values were not an actual setting. Make initialization explicit.
  service.store.exec("UPDATE claude_chats SET effort='high',revision=revision+1 WHERE effort=''");
 }
 preferred(profileId:string,model:string,fallback='high'){
  const saved=this.service.store.one<{effort:string}>('SELECT effort FROM claude_model_preferences WHERE profile_id=? AND model=?',profileId,model)?.effort;
  return isEffort(saved)?saved:isEffort(fallback)?fallback:'high';
 }
 async discard(id:string,r:any){
  r.settingsUncertain=true;
  try{await this.service.release(id,r);}catch{if(r.driver.alive)this.service.runtimes.set(id,r);}
  if(r.driver.alive)this.service.runtimes.set(id,r);
 }
 async apply(id:string,b:NativeSettingsChange,commit?:(s:ChatSession)=>void):Promise<ChatSession>{
  const service=this.service,old=service.assertAvailable(id);
  if(old.revision!==b.revision)throw new HttpError(409,'会话设置已变化，请刷新后重试');
  if(old.archived)throw new HttpError(409,'请先恢复归档会话');
  if(service.active(id)||service.background(id))throw new HttpError(409,'任务执行中或仍有后台工作，设置未改变；请先结束或停止');
  if(b.effort!==undefined&&!isEffort(b.effort))throw new HttpError(400,'请选择明确的原生推理档位');
  if(b.permission_mode!==undefined&&!isPermission(b.permission_mode))throw new HttpError(400,'不支持的 Claude 权限模式');
  const mode=b.permission_mode||old.permission_mode;
  if(mode==='bypassPermissions'&&old.permission_mode!==mode&&!b.bypass_confirmed)throw new HttpError(409,'请确认仅为当前会话启用 bypassPermissions，再提交设置');
  const profile=service.connections.get(b.profile_id||old.profile_id),model=(b.model??(b.profile_id&&b.profile_id!==old.profile_id?profile.model||'sonnet':old.model||profile.model||'sonnet'))||profile.model||'sonnet';
  const changedRoute=profile.id!==old.profile_id||model!==(old.model||profile.model||'sonnet');
  const effort=b.effort??(changedRoute?this.preferred(profile.id,model,old.effort):old.effort);
  const target:ChatSession={...old,profile_id:profile.id,profile_name:profile.name,model,effort,permission_mode:mode};
  let r=service.runtimes.get(id),committed=false;
  const restart=changedRoute||mode!==old.permission_mode;
  try{
   if(restart&&r){await service.release(id,r);if(r.driver.alive)throw Error('原生进程尚未退出');r=undefined;}
   r=await service.ensure(id,restart?target:undefined);r.settingsChanging=true;
   const issue=effortUnavailable(r.view.metadata.models,model,effort as any);if(issue)throw new HttpError(400,issue);
   if(mode==='auto'&&r.view.metadata.models.find(m=>m.value===model)?.supportsAutoMode===false)throw new HttpError(400,'当前原生模型不支持 auto 权限模式');
   if(!r.driver.setEffort)throw new HttpError(409,'当前执行器没有原生设置控制接口');
   await r.driver.setEffort(effort as any);
   if(!r.driver.alive||service.runtimes.get(id)!==r||service.closed)throw Error('原生设置回执失效');
   service.assertAvailable(id);if(service.row(id).revision!==old.revision)throw new HttpError(409,'会话在设置期间发生变化');
   service.store.transaction(()=>{
    service.store.exec('UPDATE claude_chats SET profile_id=?,profile_name=?,model=?,effort=?,permission_mode=?,revision=revision+1,updated_at=? WHERE id=?',target.profile_id,target.profile_name,target.model,target.effort,target.permission_mode,Date.now(),id);
    service.store.exec('INSERT INTO claude_model_preferences VALUES(?,?,?) ON CONFLICT(profile_id,model) DO UPDATE SET effort=excluded.effort',target.profile_id,target.model,target.effort);
    commit?.(service.row(id));
   });
   committed=true;const saved=service.row(id);r.view.session=saved;r.settingsChanging=false;r.settingsUncertain=false;
   service.patch(id,r,{type:'metadata',metadata:{...r.view.metadata,model:saved.model,effort:saved.effort,permissionMode:saved.permission_mode,settingsAcknowledged:true}});service.flush(id,r);
   service.events.publish(null,null,'claude_sessions_changed',{id,settingsChanged:true},true);return saved;
  }catch(e:any){
   if(r){r.settingsChanging=false;await this.discard(id,r);}
   if(committed)throw new HttpError(503,'设置已保存，但界面同步尚未确认；请使用同一操作编号核对，没有发送或重做任务。');
   throw e instanceof HttpError?e:new HttpError(503,'Claude 未确认新设置；旧设置保留，没有发送或重做任务。'+String(e?.message||'').slice(0,180));
  }
 }
 async change(id:string,b:NativeSettingsChange){
  const service=this.service,op=b.operation_id;
  if(op){if(service.store.one('SELECT operation_id FROM retired_operations WHERE operation_id=?',op))throw new HttpError(410,'此操作已失效');const prior=service.duplicate(op,id,'settings',b);if(prior)return {...prior,session:service.row(id),duplicate:true};}
  return this.apply(id,b,s=>{if(op){service.reserve(op,id,'settings',b);service.done(op,{session:s,taskSubmitted:false});}}).then(session=>({session,taskSubmitted:false}));
 }
 async command(id:string,b:{operation_id:string;message:string;attachments?:string[]}){
  const command=nativeSettingCommand(b.message);if(!command)return null;
  if(command.kind==='invalid')throw new HttpError(400,command.error);
  if(b.attachments?.length)throw new HttpError(400,'设置命令请单独发送，附件保留在输入框');
  const service=this.service;let result:any;
  const receipt=(s:ChatSession)=>({control:command.kind,taskSubmitted:false,session:s,notice:command.value?`已保存当前会话设置：${command.value}`:`当前设置：${command.kind==='effort'?s.effort:command.kind==='model'?s.model:s.permission_mode}`});
  const commit=(s:ChatSession)=>{result=receipt(s);service.reserve(b.operation_id,id,'send',b);service.done(b.operation_id,result);};
  if(command.value){
   if(command.kind==='permissions'&&command.value==='bypassPermissions')throw new HttpError(409,'请从权限模式面板确认启用 bypassPermissions；没有把命令发送给模型');
   const change={revision:service.row(id).revision,...(command.kind==='effort'?{effort:command.value}:command.kind==='model'?{model:command.value}:{permission_mode:command.value})};
   await this.apply(id,change as NativeSettingsChange,commit);
  }else service.store.transaction(()=>commit(service.row(id)));
  return result;
 }
}
