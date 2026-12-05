import {join} from 'node:path';
import {mkdirSync,existsSync} from 'node:fs';
import {z} from 'zod';
import {atomicJson,readJson,type Config} from './config.js';
import {uid} from './store.js';
import {HttpError} from './manager.js';
import type {ClaudeConnection} from '../shared/claude-connections.js';
export interface SavedConnection extends ClaudeConnection {apiKey?:string}
interface Document {version:2;defaultProfileId:string;profiles:SavedConnection[]}
export const connectionSchema=z.object({id:z.string().uuid().optional(),name:z.string().trim().min(1).max(60),baseUrl:z.string().url().max(2048),apiKey:z.string().min(1).max(8192).optional(),model:z.string().trim().max(200).optional(),effort:z.enum(['','low','medium','high','xhigh','max']).optional(),protocol:z.literal('anthropic').optional(),authMode:z.enum(['api-key','bearer']).optional()}).strict();
export function normalizeBaseUrl(value:string){const url=new URL(value);if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw new HttpError(400,'使用 HTTPS 地址（本机网关可用 HTTP），不要将密钥放入地址');return url.toString().replace(/\/$/,'');}
export class ClaudeConnections {
 path:string;
 constructor(public config:Config){
  const dir=join(config.dataDir,'claude');mkdirSync(dir,{recursive:true,mode:0o700});this.path=join(dir,'connections.json');
  // Import only app-owned, editable profiles. Never invent a profile from ~/.claude.
  if(!existsSync(this.path)){const legacy=readJson<any>(join(config.dataDir,'claude-terminal','connections.json'),[]);if(!Array.isArray(legacy))throw Error('旧 Claude 连接配置格式无效');const profiles=legacy.filter(p=>p.kind==='gateway'&&p.id!=='local').map(p=>({...p,protocol:p.protocol||'anthropic',authMode:p.authMode||'api-key',model:p.model||'',effort:p.effort||''}));atomicJson(this.path,{version:2,defaultProfileId:'',profiles});}
 }
 document():Document{const v=readJson<Document>(this.path,{version:2,defaultProfileId:'',profiles:[]});if(v.version!==2||!Array.isArray(v.profiles))throw Error('Claude 连接配置格式无效');return v;}
 saved(){return this.document().profiles;}
 defaultId(){const d=this.document();return d.profiles.some(p=>p.id===d.defaultProfileId)?d.defaultProfileId:'';}
 private sourceUsable(p:Pick<SavedConnection,'baseUrl'|'sourceProvider'>):boolean{
  if(!p.sourceProvider)return false;
  const source=readJson<any>(join(this.config.agentDir,'models.json'),{providers:{}}).providers?.[p.sourceProvider];
  if(!source||typeof source.apiKey!=='string'||!source.apiKey||source.apiKey.startsWith('!'))return false;
  try{return normalizeBaseUrl(source.baseUrl)===p.baseUrl;}catch{return false;}
 }
 list():ClaudeConnection[]{const d=this.document();return d.profiles.map(({apiKey,...p})=>({...p,hasKey:!!apiKey||this.sourceUsable(p),isDefault:d.defaultProfileId===p.id}));}
 get(id:string):SavedConnection{
  if(id==='local'||!id)throw new HttpError(409,'旧的本机默认连接已停用，请在连接配置中选择可编辑的上游。');
  const p=this.saved().find(p=>p.id===id);if(!p)throw new HttpError(409,'连接配置不存在，请重新选择上游');
  if(p.protocol!=='anthropic')throw new HttpError(409,'此连接尚未切换到原生 Messages；请先确认上游支持 /v1/messages，再在连接设置中保存。客户端不再转换协议。');
  if(!p.apiKey&&p.sourceProvider){const source=readJson<any>(join(this.config.agentDir,'models.json'),{providers:{}}).providers?.[p.sourceProvider];if(!source)throw new HttpError(409,'来源的 Pi 上游已删除，请重新选择上游或在连接配置中填写 API Key');if(normalizeBaseUrl(source.baseUrl)!==p.baseUrl)throw new HttpError(409,'Pi 中的上游地址已变化，请重新导入或在此填写独立密钥');if(typeof source.apiKey!=='string'||!source.apiKey||source.apiKey.startsWith('!'))throw new HttpError(409,'该上游需要在 Claude 连接配置中填写 API Key');return {...p,apiKey:source.apiKey};}
  if(!p.apiKey)throw new HttpError(409,'请在连接配置中补充 API Key');return p;
 }
 usable(id:string):boolean{try{this.get(id);return true;}catch{return false;}}
 save(raw:unknown){
  const b=connectionSchema.parse(raw),baseUrl=normalizeBaseUrl(b.baseUrl),d=this.document(),old=b.id?d.profiles.find(p=>p.id===b.id):undefined;
  if(b.id&&!old)throw new HttpError(404,'连接配置不存在');if(!b.apiKey&&!old?.apiKey&&!old?.sourceProvider)throw new HttpError(400,'请输入此网关的 API Key');
  if(old?.sourceProvider&&!b.apiKey&&!old.apiKey&&baseUrl!==old.baseUrl)throw new HttpError(400,'更换导入连接的地址时，请填写此新地址的 API Key');
  const value:SavedConnection={id:old?.id||uid(),name:b.name,kind:'gateway',baseUrl,model:b.model??old?.model??'',effort:b.effort??old?.effort??'',protocol:'anthropic',authMode:b.authMode||old?.authMode||'api-key',...(b.apiKey||old?.apiKey?{apiKey:b.apiKey||old?.apiKey}:{}),...(!b.apiKey&&old?.sourceProvider?{sourceProvider:old.sourceProvider}:{}),hasKey:true,updatedAt:Date.now()};
  d.profiles=[...d.profiles.filter(p=>p.id!==value.id),value];atomicJson(this.path,d);return this.list().find(p=>p.id===value.id)!;
 }
 setDefault(id:string){const d=this.document();if(!d.profiles.some(p=>p.id===id))throw new HttpError(404,'默认连接不存在');d.defaultProfileId=id;atomicJson(this.path,d);return {defaultProfileId:id};}
 remove(id:string){const d=this.document();if(!d.profiles.some(p=>p.id===id))throw new HttpError(404,'连接配置不存在');d.profiles=d.profiles.filter(p=>p.id!==id);if(d.defaultProfileId===id)d.defaultProfileId=d.profiles[0]?.id||'';atomicJson(this.path,d);}
 private piProvider(name:string):any{const p=readJson<any>(join(this.config.agentDir,'models.json'),{providers:{}}).providers?.[name];if(!p)throw new HttpError(404,'Pi 中没有这个上游');return p;}
 importable(){const all=readJson<any>(join(this.config.agentDir,'models.json'),{providers:{}}).providers||{};return Object.entries<any>(all).filter(([,p])=>p.baseUrl&&['openai-completions','anthropic-messages'].includes(p.api)).map(([name,p])=>({name,baseUrl:p.baseUrl,protocol:'anthropic',models:(p.models||[]).map((m:any)=>m.id),importedId:this.saved().find(x=>x.sourceProvider===name)?.id||null}));}
 importFromPi(name:string,makeDefault=false){const p=this.piProvider(name),baseUrl=normalizeBaseUrl(p.baseUrl);if(!['openai-completions','anthropic-messages'].includes(p.api))throw new HttpError(400,'此上游协议暂不支持导入 Claude');
  const d=this.document();let value=d.profiles.find(x=>x.sourceProvider===name);
  if(!value){value={id:uid(),name,kind:'gateway',baseUrl,sourceProvider:name,model:p.models?.[0]?.id||'',effort:'',protocol:'anthropic',authMode:p.api==='openai-completions'?'bearer':'api-key',hasKey:true,updatedAt:Date.now()};d.profiles.push(value);}
  if(makeDefault)d.defaultProfileId=value.id;atomicJson(this.path,d);return this.list().find(x=>x.id===value!.id)!;
 }
}
/** Every app-managed launch defines its own route, credentials and model.
 * Project instructions/skills/hooks remain native; global upstream settings do not win. */
export function launchSettings(profile:SavedConnection,model=profile.model||'sonnet'){
 const baseUrl=profile.baseUrl.replace(/\/v1$/,'');
 const key=profile.apiKey;if(!key)throw new HttpError(409,'此连接没有可用密钥');
 const bearer=profile.authMode==='bearer';
 // Native aliases must expand via Claude's own model catalog, not map recursively
 // to themselves. Clear stale global alias overrides; pin only explicit model IDs.
 const mapped=/^(?:default|sonnet|opus|haiku|opusplan)(?:\[1m\])?$/.test(model)?'':model;
 const env:Record<string,string>={DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_USE_BEDROCK:'',CLAUDE_CODE_USE_VERTEX:'',CLAUDE_CODE_USE_FOUNDRY:'',CLAUDE_CODE_USE_ANTHROPIC_AWS:'',ANTHROPIC_BASE_URL:baseUrl,ANTHROPIC_API_KEY:bearer?'':key,ANTHROPIC_AUTH_TOKEN:bearer?key:'',CLAUDE_CODE_OAUTH_TOKEN:'',ANTHROPIC_CUSTOM_HEADERS:'',ANTHROPIC_MODEL:model,ANTHROPIC_DEFAULT_SONNET_MODEL:mapped,ANTHROPIC_DEFAULT_OPUS_MODEL:mapped,ANTHROPIC_DEFAULT_HAIKU_MODEL:mapped,ANTHROPIC_SMALL_FAST_MODEL:mapped,CLAUDE_CODE_SUBAGENT_MODEL:mapped};
 return {model,env};
}
