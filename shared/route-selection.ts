import type {ModelChoice} from './types.js';
export interface ModelRoute {provider:string;model:string}
export function sameRoute(a:ModelRoute,b:ModelRoute):boolean{return a.provider===b.provider&&a.model===b.model;}
/** Provider and model are separate identifiers; display names never route requests. */
export function providerModels(models:ModelChoice[],provider:string):ModelChoice[]{
 const seen=new Set<string>();return models.filter(m=>{if(m.provider!==provider||seen.has(m.id))return false;seen.add(m.id);return true;});
}
export function availableProviders(models:ModelChoice[]):string[]{return [...new Set(models.map(m=>m.provider).filter(Boolean))];}
export function chooseProvider(models:ModelChoice[],current:ModelRoute,provider:string):{kind:'unchanged'}|{kind:'switch';route:ModelRoute}|{kind:'choose-model';provider:string}|{kind:'unavailable'}{
 if(provider===current.provider)return {kind:'unchanged'};
 const choices=providerModels(models,provider);if(!choices.length)return {kind:'unavailable'};
 if(choices.some(m=>m.id===current.model))return {kind:'switch',route:{provider,model:current.model}};
 return {kind:'choose-model',provider};
}
export function modelLabel(model:ModelChoice,choices:ModelChoice[]):string{
 const name=model.name||model.id;
 return name!==model.id&&choices.some(m=>m.id!==model.id&&(m.name||m.id)===name)?`${name} (${model.id})`:name;
}
