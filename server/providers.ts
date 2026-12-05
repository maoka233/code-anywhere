import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {join} from 'node:path';
import {getBuiltinModel as getModel} from '@earendil-works/pi-ai/providers/all';
import {type Config,atomicJson,readJson,readPiVersion} from './config.js';
import {hash,type Store} from './store.js';
import {Manager,HttpError} from './manager.js';
import type {Events} from './events.js';
import {applyExecutionPolicy,executionPolicy} from './execution-policy.js';
import {registerModelDiscovery,discoveryURL} from './model-discovery.js';
import {recentModelProfile} from './model-profile-updates.js';
import {activeStates} from '../shared/types.js';
import {publicCompat,declaredLevels,modelKey,thinkingLevels,type ProviderConfig,type ProviderModel} from '../shared/model-settings.js';
const protocols=z.enum(['openai-completions','openai-responses','anthropic-messages','google-generative-ai']);
const mapSchema=z.object(Object.fromEntries(thinkingLevels.map(l=>[l,z.union([z.string().min(1).max(40),z.null()]).optional()]))).strict();
const requestCompatSchema=z.object({supportsReasoningEffort:z.boolean().optional(),sendSessionAffinityHeaders:z.boolean().optional(),sessionAffinityFormat:z.enum(['openai','openai-nosession','openrouter']).optional()}).strict();
const modelSchema=z.object({contextWindow:z.number().int().min(1024).max(10000000).optional(),maxTokens:z.number().int().min(1).max(1000000).optional(),compat:requestCompatSchema.optional(),id:z.string().trim().min(1).max(200),name:z.string().max(200).optional(),api:protocols.nullable().optional(),reasoning:z.boolean().optional(),thinkingLevelMap:mapSchema.optional(),input:z.array(z.enum(['text','image'])).min(1).optional(),defaultThinking:z.enum(thinkingLevels).optional()});
const saveSchema=z.object({name:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),baseUrl:z.url(),api:protocols,apiKey:z.string().max(10000).optional(),models:z.array(modelSchema).min(1).max(300),defaultModel:z.string().min(1).max(200).optional(),makeDefault:z.boolean().optional(),createOnly:z.boolean().optional(),expectedRevision:z.string().optional()});
export function suggestedModel(id:string):ProviderModel['suggested'] {
  const recent=recentModelProfile(id);if(recent)return recent;
  const provider=/^grok-/.test(id)?'xai':/^gpt-|^o[134](?:-|$)/.test(id)?'openai':/^claude-/.test(id)?'anthropic':null;
  if(!provider)return undefined;
  const model=getModel(provider as any,id as any);
  if(!model)return undefined;
  return {...(provider==='xai'?{api:'openai-responses'}:{}),input:model.input,contextWindow:model.contextWindow,maxTokens:model.maxTokens,reasoning:!!model.reasoning,thinkingLevelMap:model.thinkingLevelMap,...(['xai','openai'].includes(provider)?{compat:{supportsReasoningEffort:!!model.reasoning,sendSessionAffinityHeaders:true,sessionAffinityFormat:'openai' as const}}:{}),source:`Pi ${readPiVersion()} / ${provider}`};
}
export function registerProviders(app:FastifyInstance,config:Config,store:Store,manager:Manager,events:Events) {
  const modelPath=join(config.agentDir,'models.json'),configPath=join(config.dataDir,'config.json');
  const load=()=>readJson<any>(modelPath,{providers:{}});
  const revision=()=>hash(JSON.stringify({models:load(),defaults:config.modelDefaults||{},provider:config.defaultProvider,model:config.defaultModel}));
  const checkRevision=(expected?:string)=>{if(expected&&expected!==revision())throw new HttpError(409,'配置已被另一台设备修改，请重新打开设置后再保存');};
  function view():ProviderConfig {
    const data=load();
    return {defaultProvider:config.defaultProvider,defaultModel:config.defaultModel,defaultThinking:config.defaultThinking,revision:revision(),execution:executionPolicy(config),providers:Object.entries(data.providers||{}).map(([name,p]:any)=>({name,baseUrl:p.baseUrl||'',api:p.api||'openai-completions',configured:!!p.apiKey,models:(p.models||[]).map((m:any)=>({id:m.id,name:m.name,api:m.api,compat:publicCompat({...p.compat,...m.compat}),reasoning:!!m.reasoning,thinkingLevelMap:m.thinkingLevelMap,input:m.input,contextWindow:m.contextWindow,maxTokens:m.maxTokens,defaultThinking:config.modelDefaults?.[modelKey(name,m.id)],suggested:suggestedModel(m.id)}))}))};
  }
  async function change(fn:()=>void) {
    if(manager.reconfiguring||manager.locks.size||store.runs().some(r=>activeStates.includes(r.state)))throw new HttpError(409,'请先结束当前任务，再修改模型配置');
    manager.reconfiguring=true;
    try {
      fn();
      for(const [id,r] of manager.runtimes){manager.runtimes.delete(id);await r.rpc.close();}
      events.publish(null,null,'config_changed',{},true);
    } finally {manager.reconfiguring=false;}
  }
  app.get('/api/config',view);
  registerModelDiscovery(app,load,suggestedModel);
  app.get<{Querystring:{model:string}}>('/api/config/model-profile',req=>({suggested:suggestedModel(z.string().min(1).max(200).parse(req.query.model))||null}));
  app.post('/api/config/provider',async req=>{
    const b=saveSchema.parse(req.body),url=new URL(b.baseUrl);
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw new HttpError(400,'API 地址须使用 HTTP/HTTPS，且不能把密钥放在网址中');
    if(new Set(b.models.map(m=>m.id)).size!==b.models.length)throw new HttpError(400,'同一上游的模型 ID 不能重复');
    if(b.makeDefault&&b.defaultModel&&!b.models.some(m=>m.id===b.defaultModel))throw new HttpError(400,'默认模型必须在此上游的模型列表中');
    const selected=b.defaultModel&&b.models.some(m=>m.id===b.defaultModel)?b.defaultModel:b.models[0].id;
    let defaultsChanged=false;
    await change(()=>{
      checkRevision(b.expectedRevision);
      const data=load();data.providers??={};
      if(b.createOnly&&data.providers[b.name])throw new HttpError(409,'此名称已经存在，请选择其他名称或编辑已有上游');
      const old=data.providers[b.name]||{};
      if(!b.apiKey&&!old.apiKey)throw new HttpError(400,'新增上游需要填写 API Key');
      if(!b.apiKey&&old.baseUrl&&discoveryURL(b.baseUrl,b.api).href!==discoveryURL(old.baseUrl,old.api||b.api).href)throw new HttpError(400,'API 地址已改变，请重新填写 Key 后保存');
      const defaults={...config.modelDefaults};
      const models=b.models.map(m=>{
        const previous=(old.models||[]).find((x:any)=>x.id===m.id)||{};
        const {defaultThinking,compat,...fields}=m;
        const next={...previous,...fields,...(compat?{compat:{...previous.compat,...compat}}:{})};
        if(m.api===null)delete next.api;
        next.reasoning??=false;next.name??=m.id;next.input??=['text'];
        const levels=declaredLevels(next);
        if(!levels.length)throw new HttpError(400,`${m.id} 至少需要一个可用推理档位`);
        if(defaultThinking&&!levels.includes(defaultThinking))throw new HttpError(400,`${m.id} 的默认推理档位不在可用范围内`);
        const oldDefault=defaults[modelKey(b.name,m.id)];
        defaults[modelKey(b.name,m.id)]=defaultThinking||(oldDefault&&levels.includes(oldDefault as any)?oldDefault:levels.includes('low')?'low':levels[0]);
        return next;
      });
      // Updating a model retains its compat, headers, token limits, costs and other native metadata.
      const replacement={...old,baseUrl:b.baseUrl,api:b.api,apiKey:b.apiKey||old.apiKey,models};
      const nextConfig={...config,modelDefaults:defaults};
      if(b.makeDefault||!config.defaultProvider){nextConfig.defaultProvider=b.name;nextConfig.defaultModel=selected;nextConfig.defaultThinking=defaults[modelKey(b.name,selected)]||'off';}
      else if(config.defaultProvider===b.name){
        const nextDefaultModel=models.some(m=>m.id===config.defaultModel)?config.defaultModel:selected;
        nextConfig.defaultModel=nextDefaultModel;
        nextConfig.defaultThinking=defaults[modelKey(b.name,nextDefaultModel)]||config.defaultThinking||'off';
      }
      defaultsChanged=nextConfig.defaultProvider!==config.defaultProvider||nextConfig.defaultModel!==config.defaultModel||nextConfig.defaultThinking!==config.defaultThinking;
      const previousData=structuredClone(data);data.providers[b.name]=replacement;
      atomicJson(modelPath,data);
      try{atomicJson(configPath,nextConfig);}catch(e){atomicJson(modelPath,previousData);throw e;}
      Object.assign(config,nextConfig);
    });
    if(defaultsChanged)events.publish(null,null,'defaults_changed',{},true);
    return {ok:true,config:view()};
  });
  app.post('/api/config/default',async req=>{
    const b=z.object({provider:z.string(),model:z.string(),expectedRevision:z.string().optional()}).parse(req.body);
    if(manager.reconfiguring)throw new HttpError(409,'配置正在保存，请稍后再选');
    checkRevision(b.expectedRevision);const m=load().providers?.[b.provider]?.models?.find((m:any)=>m.id===b.model);
    if(!m)throw new HttpError(404,'找不到这个上游与模型');
    const levels=declaredLevels(m),preferred=config.modelDefaults?.[modelKey(b.provider,b.model)];
    const next={...config,defaultProvider:b.provider,defaultModel:b.model,defaultThinking:preferred&&levels.includes(preferred as any)?preferred:levels.includes('low')?'low':levels[0]};
    // Selecting the default affects only future conversations. Never close or
    // reconfigure a running Pi process just to update this preference.
    atomicJson(configPath,next);Object.assign(config,next);
    events.publish(null,null,'defaults_changed',{},true);
    return {ok:true,config:view()};
  });
  app.delete<{Params:{name:string}}>('/api/config/providers/:name',async req=>{
    const name=req.params.name;let defaultsChanged=false;
    await change(()=>{
      const data=load();if(!data.providers?.[name])throw new HttpError(404,'上游不存在');
      const previousData=structuredClone(data);
      delete data.providers[name];
      let nextConfig=config;
      if(config.defaultProvider===name){
        const fallback=Object.entries<any>(data.providers).find(([,p])=>Array.isArray(p?.models)&&p.models.length>0);
        if(fallback){
          const [nextProvider,nextEntry]=fallback,nextModel=nextEntry.models[0],levels=declaredLevels(nextModel),preferred=config.modelDefaults?.[modelKey(nextProvider,nextModel.id)];
          nextConfig={...config,defaultProvider:nextProvider,defaultModel:nextModel.id,defaultThinking:preferred&&levels.includes(preferred as any)?preferred:levels.includes('low')?'low':levels[0]};
        }else{
          nextConfig={...config,defaultProvider:'',defaultModel:'',defaultThinking:'off'};
        }
        defaultsChanged=true;
      }
      atomicJson(modelPath,data);
      if(defaultsChanged){
        try{atomicJson(configPath,nextConfig);}catch(e){atomicJson(modelPath,previousData);throw e;}
        Object.assign(config,nextConfig);
      }
    });
    if(defaultsChanged)events.publish(null,null,'defaults_changed',{},true);
    return {ok:true,config:view()};
  });
  app.post('/api/config/execution',async req=>{
    const b=z.object({maxRetries:z.number().int().min(0).max(3),requestTimeoutMs:z.number().int().min(15000).max(900000),idleTimeoutMs:z.number().int().min(15000).max(300000)}).parse(req.body);
    await change(()=>{
      const next={...config,execution:b};applyExecutionPolicy(next);atomicJson(configPath,next);Object.assign(config,next);
    });return {ok:true,config:view()};
  });
  app.post<{Params:{name:string}}>('/api/config/providers/:name/probe',async req=>{
    const provider=load().providers?.[req.params.name];if(!provider)throw new HttpError(404,'上游不存在');
    const raw=provider.apiKey;
    if(typeof raw!=='string'||raw.startsWith('!')||raw.includes('$'))throw new HttpError(400,'此密钥使用动态解析，请通过实际会话验证连接');
    const url=new URL(provider.baseUrl.replace(/\/$/,'')+'/models');
    const headers:Record<string,string>={Accept:'application/json'};
    if(provider.api==='anthropic-messages'){headers['x-api-key']=raw;headers['anthropic-version']='2023-06-01';}
    else if(provider.api==='google-generative-ai')headers['x-goog-api-key']=raw;
    else headers.Authorization='Bearer '+raw;
    const started=Date.now();
    try {
      const response=await fetch(url,{headers,signal:AbortSignal.timeout(10000),redirect:'error'});
      if(!response.ok){await response.body?.cancel();return {ok:false,status:response.status,latencyMs:Date.now()-started,message:'模型列表接口未成功；不代表所有生成功能均不可用'};}
      const body=await response.json() as any;
      return {ok:true,status:response.status,latencyMs:Date.now()-started,models:Array.isArray(body.data)?body.data.length:Array.isArray(body.models)?body.models.length:null,message:'模型列表可达；此检查未调用模型生成，也未验证推理参数生效'};
    }catch{return {ok:false,status:0,latencyMs:Date.now()-started,message:'连接失败或 10 秒内未返回模型列表'};}
  });
}
