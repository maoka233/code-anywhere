import {openSync,readSync,closeSync,lstatSync} from 'node:fs';
import type {Store} from './store.js';
export const pendingEmailLabel='Google 账号（邮箱同步中）';
export const defaultAccountLabels=new Set(['Google 账号','新账号',pendingEmailLabel]);
export function validAccountEmail(value:unknown):string|undefined {
 if(typeof value!=='string')return;const email=value.trim();
 if(email.length>254||!/^[-A-Za-z0-9.!#$%&'*+/=?^_`{|}~]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(email))return;
 return email;
}
/** Only the installed native authentication component's explicit identity lines.
 * Never infer an email from prompts, account labels, token payloads or a random
 * address appearing elsewhere in logs. Called only after a successful native op. */
export function nativeAccountEmail(output:string):string|undefined {
 const text=output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');const found=new Set<string>();
 for(const line of text.split(/\r?\n/)){
  const m=/^\w\d{4}\s+.*?\bserver_oauth\.go:\d+\]\s+(?:applyAuthResult:\s+email=([^,\s]+)(?:,|$)|OAuth:\s+authenticated successfully as\s+([^\s]+)\s*$)/.exec(line)
   ||/^(?:Already authenticated as|Authenticated as|Authentication successful for)\s+["']?([^\s"']+)["']?\s*$/.exec(line);
  if(m){const email=validAccountEmail((m[1]||m[2]||'').replace(/["']$/,'').replace(/\.$/,''));if(email)found.add(email);}
 }
 return found.size===1?[...found][0]:undefined;
}
function cleanTierLabel(value:unknown):string|undefined {
 if(typeof value!=='string')return;
 const cleaned=value.replace(/[\r\n\t]+/g,' ').trim();
 if(!cleaned||cleaned.length>80)return;
 return cleaned;
}
const knownTierIds:Record<string,string>={
 'free-tier':'Free',
 'g1-plus-tier':'Google AI Plus',
 'g1-pro-tier':'Google AI Pro',
 'g1-ultra-lite-tier':'Google AI Ultra',
 'g1-ultra-tier':'Google AI Ultra',
 'standard-tier':'Standard',
 'enterprise-tier':'Enterprise',
};
export function formatCodeAssistTier(paidTier:unknown,currentTier?:unknown):string|undefined {
 const resolve=(raw:unknown,allowProductFallback:boolean):string|undefined=>{
  if(typeof raw==='string'){const key=raw.trim().toLowerCase();return knownTierIds[key]||cleanTierLabel(raw);}
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return;
  const obj=raw as Record<string,unknown>,id=cleanTierLabel(obj.id)?.toLowerCase(),name=cleanTierLabel(obj.name);
  if(id==='free-tier'){
   if(name&&!/^(?:free|antigravity|antigravity starter quota)$/i.test(name))return name;
   return 'Free';
  }
  if(name&&(allowProductFallback||!/^antigravity$/i.test(name)))return name;
  if(id&&knownTierIds[id])return knownTierIds[id];
  return id?cleanTierLabel(obj.id):undefined;
 };
 return resolve(paidTier,false)||resolve(currentTier,false);
}
/** Extract official tier metadata from the read-only /quota loadCodeAssist log.
 * Never read credentials or invent a tier when responses disagree. */
export function nativeAccountTier(output:string):string|undefined {
 const text=output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,''),lines=text.split(/\r?\n/),found=new Set<string>();
 for(let i=0;i<lines.length;i++){
  if(!/^\w\d{4}\s+.*?\bhttp_helpers\.go:\d+\]\s+Response from https:\/\/[^\s]+:loadCodeAssist:\s*$/.test(lines[i]))continue;
  const body:string[]=[];let bytes=0;
  for(let j=i+1;j<lines.length;j++){
   if(/^[IWEF]\d{4}\s/.test(lines[j]))break;
   bytes+=lines[j].length+1;if(bytes>131072){body.length=0;break;}
   body.push(lines[j]);
  }
  if(!body.length)continue;
  try{const parsed=JSON.parse(body.join('\n')),tier=formatCodeAssistTier(parsed?.paidTier,parsed?.currentTier);if(tier)found.add(tier);}catch{}
 }
 return found.size===1?[...found][0]:undefined;
}
/** Read a bounded native log, returning ONLY the allowlisted email and tier.
 * Never read a credential file; temporary log files are removed by their owning operation. */
export function readNativeAccountIdentity(path:string):{email?:string;tier?:string} {
 let fd:number|undefined;try{const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.size>2*1024*1024)return {};fd=openSync(path,'r');const b=Buffer.alloc(Math.min(s.size,2*1024*1024));const n=readSync(fd,b,0,b.length,0);const text=b.subarray(0,n).toString('utf8');return {email:nativeAccountEmail(text),tier:nativeAccountTier(text)};}catch{return {};}finally{if(fd!==undefined)closeSync(fd);}
}
export function readNativeAccountEmail(path:string):string|undefined {
 return readNativeAccountIdentity(path).email;
}
function dataOf(raw:unknown):Record<string,unknown>{try{const v=JSON.parse(String(raw||'{}'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}}
/** Default/local-part migration labels become email; explicit owner labels win. */
export function accountLabelMode(label:string,email:string|undefined,data:Record<string,unknown>):'email'|'custom'{
 if(data.labelSource==='custom')return 'custom';if(data.labelSource==='email')return 'email';
 return defaultAccountLabels.has(label)||!!email&&(label===email||label===email.split('@')[0])?'email':'custom';
}
export function applyAccountEmail(store:Store,id:string,rawEmail:string,now=Date.now()):boolean {
 const email=validAccountEmail(rawEmail);if(!email)return false;
 const a=store.one<{label:string;email:string|null;data:string}>('SELECT label,email,data FROM agy_accounts WHERE id=?',id);if(!a)return false;
 const data=dataOf(a.data),mode=accountLabelMode(a.label,a.email||email,data),label=mode==='email'?email:a.label;
 data.labelSource=mode;data.identitySource='native-auth';data.identityUpdatedAt=now;
 store.exec('UPDATE agy_accounts SET email=?,label=?,data=?,updated_at=? WHERE id=?',email,label,JSON.stringify(data),now,id);return true;
}
export function applyAccountTier(store:Store,id:string,rawTier:string,now=Date.now()):boolean {
 const tier=cleanTierLabel(rawTier);if(!tier)return false;
 const a=store.one<{id:string}>('SELECT id FROM agy_accounts WHERE id=?',id);if(!a)return false;
 store.exec('UPDATE agy_accounts SET tier=?,updated_at=? WHERE id=?',tier,now,id);return true;
}
export function normalizeExistingAccountLabels(store:Store):void {
 for(const a of store.all<{id:string;label:string;email:string|null;data:string}>('SELECT id,label,email,data FROM agy_accounts')){
  const email=validAccountEmail(a.email);if(!email)continue;const data=dataOf(a.data),mode=accountLabelMode(a.label,email,data),label=mode==='email'?email:a.label;
  if(label!==a.label||data.labelSource!==mode){data.labelSource=mode;store.exec('UPDATE agy_accounts SET label=?,data=? WHERE id=?',label,JSON.stringify(data),a.id);}
 }
}
