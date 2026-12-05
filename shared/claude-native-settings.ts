/** Values are native Claude settings, not rewritten model prompts. */
export const effortChoices=['low','medium','high','xhigh','max','ultracode'] as const;
export type EffortChoice=typeof effortChoices[number];
export const permissionChoices=['default','acceptEdits','plan','auto','dontAsk','bypassPermissions'] as const;
export type NativePermissionMode=typeof permissionChoices[number];
export const effortLabels:Record<EffortChoice,string>={low:'low · 低',medium:'medium · 中',high:'high · 高',xhigh:'xhigh · 极高',max:'max · 最大',ultracode:'ultracode · 工作流'};
export const permissionLabels:Record<NativePermissionMode,string>={default:'标准确认',acceptEdits:'自动编辑',plan:'先规划',auto:'自动审核',dontAsk:'仅预先允许',bypassPermissions:'跳过权限确认'};
export const permissionDescriptions:Record<NativePermissionMode,string>={default:'按 Claude 原生规则确认操作。',acceptEdits:'自动接受工作目录内的文件编辑；其他操作仍依原生规则确认。',plan:'先阅读、分析并提出计划；批准计划后再执行。',auto:'由 Claude 原生分类器审核操作；是否可用取决于当前模型、账号和原生配置。',dontAsk:'需要询问的操作直接拒绝；只运行原生规则已允许的操作，不等于全部放行。',bypassPermissions:'原生跳过常规工具权限确认；模型可能直接修改文件、运行命令和访问网络。只对当前会话启用，不改变 Mac 或其他会话的权限。'};
export function isEffort(value:unknown):value is EffortChoice{return effortChoices.includes(value as EffortChoice);}
export function isPermission(value:unknown):value is NativePermissionMode{return permissionChoices.includes(value as NativePermissionMode);}
export const nativeEffort=(value:EffortChoice)=>value==='ultracode'?'xhigh':value;
export interface NativeModelInfo {value:string;displayName:string;description?:string;resolvedModel?:string;supportedEffortLevels?:string[];effortLevels?:string[];supportsEffort?:boolean;supportsAutoMode?:boolean;}
/** Copy capability evidence only from an exact native resolved-model match.
 * A client-generated display row must not hide the native alias capabilities. */
export function resolvedModelInfo(models:readonly NativeModelInfo[],model:string):NativeModelInfo|undefined{
 const levels=(m?:NativeModelInfo)=>m?.supportedEffortLevels??m?.effortLevels;
 const exact=models.find(m=>m.value===model),donor=models.find(m=>m.resolvedModel===model&&levels(m)!==undefined);
 if(!exact)return donor?{...donor,supportedEffortLevels:levels(donor),value:model,displayName:model}:undefined;
 return {...donor,...exact,supportedEffortLevels:levels(exact)??levels(donor),supportsEffort:exact.supportsEffort??donor?.supportsEffort,supportsAutoMode:exact.supportsAutoMode??donor?.supportsAutoMode};
}
export function normalizeNativeModels(models:readonly NativeModelInfo[],selected:string):NativeModelInfo[]{
 const result=models.map(m=>({...m,...resolvedModelInfo(models,m.value)}));
 if(!result.some(m=>m.value===selected))result.unshift(resolvedModelInfo(models,selected)||{value:selected,displayName:selected,description:'当前连接指定的模型（能力尚未确认）'});
 return result;
}
export function effortUnavailable(models:readonly NativeModelInfo[],model:string,selection:EffortChoice):string|undefined{
 const info=resolvedModelInfo(models,model),level=nativeEffort(selection);
 if(info?.supportedEffortLevels&&!info.supportedEffortLevels.includes(level)||info?.supportsEffort===false)return '当前原生模型不支持 '+selection+'；请明确选择支持的档位，不会自动降档。';
 if(!info?.supportedEffortLevels&&selection!=='high')return '尚未取得当前原生模型的推理档位，请先读取模型信息。';
}
export interface NativeSettingsChange {revision:number;operation_id?:string;effort?:string;permission_mode?:NativePermissionMode;model?:string;profile_id?:string;bypass_confirmed?:boolean;}
export type NativeCommand={kind:'effort';value?:EffortChoice}|{kind:'model';value?:string}|{kind:'permissions';value?:NativePermissionMode}|{kind:'invalid';error:string};
export function nativeSettingCommand(text:string):NativeCommand|null{
 const match=text.trim().match(/^\/(effort|model|permissions)(?:\s+([\s\S]*))?$/i);if(!match)return null;
 const name=match[1].toLowerCase(),value=(match[2]||'').trim();
 if(name==='effort')return !value?{kind:'effort'}:isEffort(value.toLowerCase())?{kind:'effort',value:value.toLowerCase() as EffortChoice}:{kind:'invalid',error:'请选择明确档位：/effort low|medium|high|xhigh|max|ultracode。'};
 if(name==='model')return !value?{kind:'model'}:/^[^\s]{1,200}$/.test(value)?{kind:'model',value}:{kind:'invalid',error:'/model 后填写一个完整模型 ID；请勿把提供商名称和模型 ID 用空格拼接。'};
 return !value?{kind:'permissions'}:isPermission(value)?{kind:'permissions',value}:{kind:'invalid',error:'权限模式请使用 '+permissionChoices.join(' / ')};
}
