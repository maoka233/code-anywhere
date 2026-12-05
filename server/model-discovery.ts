import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {ProviderModel} from '../shared/model-settings.js';
import {declaredLevels} from '../shared/model-settings.js';
import {HttpError} from './manager.js';

const protocol=z.enum(['openai-completions','openai-responses','anthropic-messages','google-generative-ai']);
const requestSchema=z.object({name:z.string().max(80).optional(),baseUrl:z.string().min(1).max(2048).optional(),api:protocol.optional(),apiKey:z.string().max(10000).optional()}).strict();
export interface DiscoveredModel {id:string;name:string;profile:ProviderModel;known:boolean}
export interface DiscoveryResult {models:DiscoveredModel[];fetchedAt:string;latencyMs:number;complete:boolean;warning?:string;pages:number}
export function discoveryURL(base:string,api:string):URL {
 let url:URL;try{url=new URL(base);}catch{throw new HttpError(400,'API 地址格式不正确，请填写完整的 HTTP/HTTPS 基础地址');}
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new HttpError(400,'API 地址应为 HTTP/HTTPS 基础地址，不包含密码、查询参数或片段');
 url.pathname=url.pathname.replace(/\/+$/,'');
 if(/\/(?:chat\/completions|responses|messages)$/.test(url.pathname))throw new HttpError(400,'请填写 API 基础地址（例如以 /v1 结尾），不要填写生成接口');
 if(!url.pathname||url.pathname==='/')url.pathname=api==='google-generative-ai'?'/v1beta':'/v1';
 if(!url.pathname.endsWith('/models'))url.pathname+='/models';
 return url;
}
function credential(raw:unknown):string {
 if(typeof raw!=='string'||!raw.trim())throw new HttpError(400,'请先填写此上游的 API Key');
 if(raw.startsWith('!')||raw.includes('${'))throw new HttpError(400,'此密钥由动态命令解析，读取列表时请显式填写 Key；不会运行密钥命令');
 return process.env[raw]||raw;
}
function safeString(value:unknown,max=200):string {return typeof value==='string'&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)?value:'';}
async function jsonBody(response:Response,max:number):Promise<any>{
 if(!response.body)throw new HttpError(502,'模型列表返回了空响应，原模型配置未改变');
 const reader=response.body.getReader();let bytes=0;const chunks:Uint8Array[]=[];
 try{while(true){const result=await reader.read();if(result.done)break;bytes+=result.value.byteLength;if(bytes>max)throw new HttpError(502,'模型列表响应过大，读取已停止；原配置未改变');chunks.push(result.value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new HttpError(502,'上游没有返回有效的 JSON 模型列表；可保留原模型或手动添加');}
}
export async function discoverModels(provider:{baseUrl:string;api:string;apiKey:string;headers?:Record<string,string>},suggest:(id:string)=>ProviderModel['suggested'],options:{fetcher?:typeof fetch;timeoutMs?:number}={}):Promise<DiscoveryResult>{
 const start=Date.now(),base=discoveryURL(provider.baseUrl,provider.api),headers:Record<string,string>={};
 for(const [name,value]of Object.entries(provider.headers||{}))if(typeof value==='string'&&!['host','cookie','content-length','connection','transfer-encoding','authorization','x-api-key','x-goog-api-key'].includes(name.toLowerCase())){
  if(value.startsWith('!'))throw new HttpError(400,'模型列表不执行动态请求头命令');headers[name]=process.env[value]||value;
 }
 headers.Accept='application/json';
 // Saved credentials are resolved only in the Mac process and never included in returned data.
 const key=credential(provider.apiKey);
 if(provider.api==='anthropic-messages'){headers['x-api-key']=key;headers['anthropic-version']='2023-06-01';}
 else if(provider.api==='google-generative-ai')headers['x-goog-api-key']=key;
 else headers.Authorization='Bearer '+key;
 const signal=AbortSignal.timeout(options.timeoutMs??15000),models=new Map<string,DiscoveredModel>(),seen=new Set<string>();let cursor='',complete=true,pages=0;
 try{
  do{
   const url=new URL(base);
   if(provider.api==='anthropic-messages'){url.searchParams.set('limit','100');if(cursor)url.searchParams.set('after_id',cursor);}
   if(provider.api==='google-generative-ai'){url.searchParams.set('pageSize','100');if(cursor)url.searchParams.set('pageToken',cursor);}
   const response=await (options.fetcher||fetch)(url,{headers,redirect:'error',signal});pages++;
   if(!response.ok){await response.body?.cancel();const hint=response.status===401||response.status===403?'请检查此 Key 的模型读取权限':response.status===404?'此地址没有模型列表接口，可以手动添加模型':response.status===429?'上游限流，请稍后重试':'请检查上游服务状态';throw new HttpError(502,`读取模型失败（HTTP ${response.status}）：${hint}。现有配置未改变。`);}
   const data=await jsonBody(response,2*1024*1024),rows=Array.isArray(data?.data)?data.data:Array.isArray(data?.models)?data.models:null;
   if(!rows)throw new HttpError(502,'上游未提供可识别的模型列表，现有配置未改变');
   for(const item of rows){
    if(!item||typeof item!=='object')continue;
    if(provider.api==='google-generative-ai'&&Array.isArray(item.supportedGenerationMethods)&&!item.supportedGenerationMethods.includes('generateContent'))continue;
    const id=safeString(item.id||item.name)?.replace(provider.api==='google-generative-ai'?/^models\//:/$^/,'');if(!id||models.has(id))continue;
    const name=safeString(item.display_name||item.displayName||item.name)||id,suggestion=suggest(id);
    const profile:ProviderModel={id,name,...(suggestion?.contextWindow?{contextWindow:suggestion.contextWindow}:{}),...(suggestion?.maxTokens?{maxTokens:suggestion.maxTokens}:{}),input:suggestion?.input||['text'],reasoning:suggestion?.reasoning||false,...(suggestion?.api?{api:suggestion.api}:{}),...(suggestion?.thinkingLevelMap?{thinkingLevelMap:suggestion.thinkingLevelMap}:{}),...(suggestion?.compat?{compat:suggestion.compat}:{}),suggested:suggestion};
    const levels=declaredLevels(profile);profile.defaultThinking=levels.includes('low')?'low':levels[0];
    models.set(id,{id,name,profile,known:!!suggestion});if(models.size>=2000){complete=false;break;}
   }
   const next=provider.api==='anthropic-messages'&&data.has_more?data.last_id:provider.api==='google-generative-ai'?data.nextPageToken:'';
   if(next&&(!safeString(next,2048)||seen.has(next))){complete=false;break;}
   cursor=next||'';if(cursor)seen.add(cursor);
   if(cursor&&(pages>=20||models.size>=2000)){complete=false;break;}
  }while(cursor);
 }catch(e){if(e instanceof HttpError)throw e;throw new HttpError(502,signal.aborted?'模型列表读取超时（15 秒），现有模型未改变':'无法连接模型列表接口（连接或重定向被拒绝），现有模型未改变');}
 return {models:[...models.values()].sort((a,b)=>a.id.localeCompare(b.id)),fetchedAt:new Date().toISOString(),latencyMs:Date.now()-start,pages,complete,...(!complete?{warning:'模型列表未完整读取；未列出的已有模型不会被移除，可稍后重新读取。'}:{})};
}
export function registerModelDiscovery(app:FastifyInstance,load:()=>any,suggest:(id:string)=>ProviderModel['suggested']){
 const inflight=new Set<string>();
 app.post('/api/config/discover',async req=>{
  const b=requestSchema.parse(req.body),old=b.name?load().providers?.[b.name]:undefined;
  if(b.name&&!old&&!b.apiKey)throw new HttpError(404,'上游不存在，请填写新上游的地址和 Key');
  const baseUrl=b.baseUrl||old?.baseUrl,api=b.api||old?.api||'openai-completions';
  if(!baseUrl)throw new HttpError(400,'请先填写 API 基础地址');
  const destination=discoveryURL(baseUrl,api).href;
  if(!b.apiKey&&old&&destination!==discoveryURL(old.baseUrl,old.api||api).href)throw new HttpError(400,'API 地址已改变，请重新输入 Key 后读取；不会把已保存的密钥发往新地址');
  const apiKey=b.apiKey||old?.apiKey;if(!apiKey)throw new HttpError(400,'请先填写 API Key');
  if(inflight.size>=4||inflight.has(destination))throw new HttpError(429,'此模型列表正在读取，请稍候');inflight.add(destination);
  try{return await discoverModels({baseUrl,api,apiKey,headers:old&&destination===discoveryURL(old.baseUrl,old.api||api).href?old.headers:undefined},suggest);}finally{inflight.delete(destination);}
 });
}
