/** An account challenge action is not an OAuth login or a credential. The raw
 * provider URL stays in a short-lived server cache, never in errors/receipts. */
export interface AccountVerificationAction {url:string;observedAt:number;availableUntil:number;}
export const verificationCacheMs=15*60*1000; // Our cache lifetime, not Google's expiry contract.
export function asksForAccountVerification(text:string):boolean {
 return /verify\s+your\s+(?:google\s+)?account|account\s+verification\s+(?:is\s+)?required|validation_required/i.test(text);
}
const secretKey=/^(?:access_?token|refresh_?token|id_?token|client_?secret|code_?verifier|authorization_?code|code|password|credential|api_?key)$/i;
const allowedContinueHosts=new Set(['accounts.google.com','myaccount.google.com','antigravity.google','antigravity.google.com','codeassist.google.com','cloud.google.com','developers.google.com']);
/** Validate without removing/rebuilding query parameters. Never turn a rejected
 * link into a different generic URL, and never follow it server-side. */
export function validatedAccountVerificationUrl(value:unknown):string|undefined {
 if(typeof value!=='string'||value.length>8192||value!==value.trim()||/[\s\x00-\x1f\x7f<>"'`\\]/.test(value)||/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value))return;
 if(!/^https:\/\/accounts\.google\.com(?::443)?\//i.test(value))return;
 try{const u=new URL(value);
  if(u.protocol!=='https:'||u.hostname!=='accounts.google.com'||u.username||u.password||u.port||u.hash)return;
  if(!/^\/(?:signin\/continue\/?|(?:(?:v2|v3)\/)?signin\/(?:v2\/)?challenge(?:\/[-a-zA-Z0-9_/]*)?)$/.test(u.pathname))return;
  for(const [key,v] of u.searchParams){if(secretKey.test(key)||/[\x00-\x1f\x7f]/.test(v))return;
   if(/^(?:continue|redirect_uri|redirect|next|url)$/i.test(key)){
    if(!/^https:\/\//i.test(v))return;const nested=new URL(v);
    if(!allowedContinueHosts.has(nested.hostname)||nested.username||nested.password||nested.port||nested.hash||/^\/(?:url|redirect|o\/oauth2)(?:\/|$)/i.test(nested.pathname))return;
    if(nested.hostname==='developers.google.com'&&nested.pathname!=='/gemini-code-assist/auth/auth_success_gemini')return;
    for(const k of nested.searchParams.keys())if(secretKey.test(k))return;
   }
  }
  return value;
 }catch{return;}
}
function plain(value:string):string {return value.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');}
/** Called on native error envelopes BEFORE normal log/error redaction. Do not
 * scan unrelated model output, HTML error pages, arbitrary links or token files. */
export function extractAccountVerificationUrl(...values:unknown[]):string|undefined {
 const found=new Set<string>();
 const add=(value:unknown)=>{const u=validatedAccountVerificationUrl(value);if(u)found.add(u);};
 const scan=(value:unknown,depth=0)=>{
  if(depth>7||!value)return;
  if(typeof value==='string'){
   if(value.length>512000)return;const text=plain(value);
   if(/<!doctype\s+html|<html[\s>]/i.test(text))return;
   try{const j=JSON.parse(text);if(j&&typeof j==='object'){scan(j,depth+1);return;}}catch{}
   for(const m of text.matchAll(/(?:please\s+)?verify\s+your\s+(?:google\s+)?account(?:\s+in\s+(?:your|the)\s+browser)?(?:\s+to\s+continue)?\s*[:：]\s*(https:\/\/[^\s\x00-\x1f\x7f<>"'`]+)/gi))add(m[1].replace(/[).,;]+$/,''));
  }else if(Array.isArray(value)){for(const v of value.slice(0,30))scan(v,depth+1);}
  else if(typeof value==='object'){
   const record=value as Record<string,unknown>;
   for(const key of ['validation_url','validationUrl','verification_url','verificationUrl'])if(Object.hasOwn(record,key))add(record[key]);
   for(const key of ['error','errors','message','details','metadata','stderr'])if(Object.hasOwn(record,key))scan(record[key],depth+1);
  }
 };
 for(const value of values)scan(value);
 return found.size===1?[...found][0]:undefined;
}
