import {asksForAccountVerification,type AccountVerificationAction} from './agy-verification.js';
/** Public account metadata only. Never carry OAuth material into UI events. */
export interface AccountModel {value:string;label:string;}
export interface AgyQuota {model:string;remaining:number;resetAt?:number;window?:string;}
export type AccountFailure='network'|'quota'|'auth'|'restricted'|'protocol'|'setup'|'verification';
export type AccountHealth='ready'|'cooldown'|'needs_login'|'restricted'|'retrying'|'unknown'|'login_pending'|'protocol_error'|'verifying'|'setup_required'|'verification_required';
export interface AgyAccount {
  id:string;label:string;email?:string;tier?:string;enabled:boolean;priority:number;
  state:'ready'|'login_pending'|'verifying'|'error';quotas:AgyQuota[];updatedAt:number;error?:string;
  verificationAction?:AccountVerificationAction;models?:AccountModel[];modelsUpdatedAt?:number;lastCheckedAt?:number;lastSuccessAt?:number;
  verificationRequired?:boolean;credentialSaved?:boolean;canCompleteNativeLogin?:boolean;nextRefreshAt?:number;failureKind?:AccountFailure;refreshing?:boolean;health?:AccountHealth;
}
export interface PooledModel extends AccountModel {
  accounts:Array<{id:string;label:string;available:boolean;enabled:boolean}>;
  availableAccounts:number;supportingAccounts:number;
}
export const accountHealthLabels:Record<AccountHealth,string>={verification_required:'需要 Google 账号验证',verifying:'凭据已保存，正在验证',setup_required:'凭据已保存，原生 CLI 尚未就绪',ready:'可用',cooldown:'额度用尽，等待重置',needs_login:'需要重新授权',restricted:'资格或地区受限',retrying:'暂时失败，等待复查',unknown:'等待检查',login_pending:'等待登录',protocol_error:'查询协议不兼容'};
export function isGenericBlockPage(error:string):boolean {return /<!doctype\s+html|<html[\s>]|<title>Error\s+\d{3}|images\/errors\/robot\.png/i.test(error);}
export function classifyAccountFailure(error:string):AccountFailure {
  // A gateway HTML page is not an account-level JSON eligibility decision.
  if(isGenericBlockPage(error))return 'network';
  if(/credential store mismatch/i.test(error))return 'setup';
  if(/invalid_grant|invalid_token|unauthenticated|authentication required|refresh.{0,20}(?:revoked|expired|invalid)|需要登录|重新授权/i.test(error))return 'auth';
  if(/timeout|timed out|TLS handshake|ECONN|ENOTFOUND|EAI_AGAIN|\bEOF\b|broken pipe|socket hang up|connection (?:reset|refused|closed)|proxy|network|temporary|HTTP\s*5\d\d|status(?: code)?\s*5\d\d|网络|超时/i.test(error))return 'network';
  if(/Please sign in to view available models|You are not logged into Antigravity/i.test(error))return 'auth';
  if(asksForAccountVerification(error))return 'verification';
  if(/quota|resource[_ -]?exhausted|rate.?limit|429|额度.*(?:耗尽|用尽)/i.test(error))return 'quota';
  if(/not eligible|ineligible|not available in (?:your|this) (?:region|country)|(?:region|country).{0,30}(?:not supported|unsupported)|unsupported (?:region|country)|地区不可用|资格检查.{0,12}拒绝|permission.denied|terms.of.service/i.test(error))return 'restricted';
  // Bare HTTP 403 does not prove permanent account ineligibility. Recheck via
  // the fixed egress; do not put an otherwise healthy account on a six-hour ban.
  if(/403|forbidden/i.test(error))return 'network';
  if(/unsupported|undefined|not defined|protocol|schema|unrecognized|无法解析|只读|生成轮次/i.test(error))return 'protocol';
  return 'network';
}
export function summarizeAccountFailure(error:string):string {
  if(isGenericBlockPage(error)){const status=error.match(/(?:code|status|HTTP|Error)[^\d]{0,10}(\d{3})/i)?.[1]||'403';return '查询收到通用 HTTP '+status+' 错误网页；尚未证实账号失效，保留上次成功状态并稍后复查。';}
  return error;
}
export function parseAccountModels(output:string):AccountModel[] {
  const result=new Map<string,AccountModel>();
  const add=(value:unknown,label:unknown)=>{if(typeof value==='string'&&/^[a-zA-Z0-9_.:/-]{1,200}$/.test(value))result.set(value,{value,label:typeof label==='string'&&label.trim()?label.trim().slice(0,200):value});};
  try{const parsed=JSON.parse(output),items=Array.isArray(parsed)?parsed:parsed.models||parsed.data?.models||parsed.command?.data?.models;
    if(Array.isArray(items))for(const item of items){if(typeof item==='string')add(item,item);else if(item&&typeof item==='object')add(item.id||item.model_id||item.value||item.name,item.display_name||item.displayName||item.label||item.name);}
  }catch{}
  if(result.size)return [...result.values()].slice(0,250);
  for(const line of output.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/)){
    // Installed agy emits a SINGLE tab, not two whitespace characters.
    const match=line.trim().match(/^([a-zA-Z][a-zA-Z0-9_.:/-]+)(?:\t+| {2,})(.+)$/);
    if(match)add(match[1],match[2]);
  }
  return [...result.values()].slice(0,250);
}
export function quotaApplies(q:AgyQuota,model:string):boolean {
  if(!model||q.model==='*'||q.model===model)return true;
  // These names come from the native /usage group descriptions. Unknown groups
  // are not assigned a made-up model identity or percentage.
  if(q.model==='Gemini Models'||/^gemini models$/i.test(q.model))return /^gemini-/i.test(model);
  if(q.model==='Claude and GPT models'||/^claude and gpt models$/i.test(q.model))return /^(?:claude-|gpt-)/i.test(model);
  return false;
}
export function accountCanUse(a:AgyAccount,model:string):boolean {
  if(!a.enabled||a.state!=='ready'||a.verificationRequired)return false;
  if(model&&!a.models?.some(m=>m.value===model))return false; // An unsynced account is not proof of support.
  if(!model){
    if(a.models?.length)return a.models.some(m=>accountCanUse(a,m.value));
    if(a.quotas.some(q=>q.model==='*'&&q.remaining<=0))return false;
    const groups=[...new Set(a.quotas.map(q=>q.model))];
    return !groups.length||groups.some(group=>a.quotas.filter(q=>q.model===group).every(q=>q.remaining>0));
  }
  // BOTH rolling and weekly limits must be positive. A passed reset timestamp
  // is an instruction to recheck, not proof that the provider restored quota.
  return a.quotas.filter(q=>quotaApplies(q,model)).every(q=>q.remaining>0);
}
export function accountHealth(a:AgyAccount):AccountHealth {
  if(a.failureKind==='verification')return 'verification_required';
  if(a.failureKind==='setup')return 'setup_required';
  if(a.state==='verifying'||a.verificationRequired&&!a.failureKind)return 'verifying';
  if(a.failureKind==='protocol')return 'protocol_error';
  if(a.failureKind==='network'&&a.state==='ready')return 'retrying';
  if(a.state==='login_pending')return 'login_pending';
  if(a.state==='error'){
    const kind=a.failureKind||classifyAccountFailure(a.error||'');
    return kind==='verification'?'verification_required':kind==='auth'?'needs_login':kind==='restricted'?'restricted':kind==='quota'?'cooldown':'retrying';
  }
  return accountCanUse({...a,enabled:true},'')?'ready':'cooldown';
}
export function aggregateAccountModels(accounts:AgyAccount[],selectedId?:string|null):PooledModel[]{
  const result=new Map<string,PooledModel>();
  for(const a of accounts){if(selectedId&&a.id!==selectedId)continue;
    for(const m of a.models||[]){let row=result.get(m.value);if(!row){row={...m,accounts:[],availableAccounts:0,supportingAccounts:0};result.set(m.value,row);}
      if(row.accounts.some(x=>x.id===a.id))continue;
      const available=accountCanUse(a,m.value);row.accounts.push({id:a.id,label:a.label,enabled:a.enabled,available});row.supportingAccounts++;if(available)row.availableAccounts++;
    }
  }
  return [...result.values()].sort((a,b)=>Number(b.availableAccounts>0)-Number(a.availableAccounts>0)||a.label.localeCompare(b.label));
}
export function nextAccountCheck(now:number,kind:AccountFailure|undefined,attempt:number,quotas:AgyQuota[],enabled:boolean):number{
  if(!enabled||kind==='restricted')return now+6*60*60*1000;
  if(kind==='verification')return now+5*60*1000;
  if(kind==='setup')return now+5*60*1000;
  if(kind==='auth')return now+60*60*1000;
  if(kind==='protocol')return now+6*60*60*1000;
  if(kind==='network')return now+Math.min(15*60*1000,60*1000*2**Math.min(4,Math.max(0,attempt-1)));
  let next=now+5*60*1000;
  for(const q of quotas)if(q.remaining<=0&&q.resetAt&&q.resetAt>now)next=Math.min(next,q.resetAt+2000);
  return next;
}
