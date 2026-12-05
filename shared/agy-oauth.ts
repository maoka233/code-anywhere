import type {AccountVerificationAction} from './agy-verification.js';
export const agyLoginWaitMs=15*60*1000;
export const agyLoginExchangeMs=2*60*1000;
export type AgyLoginState='starting'|'waiting'|'submitting'|'cancelling'|'succeeded'|'failed'|'expired'|'cancelled'|'interrupted';
export interface AgyLoginError {code:string;message:string;detail?:string;}
export interface AgyLoginAccountStatus {state:'pending'|'ready'|'failed'|'removed';email?:string;message?:string;checkedAt?:number;canCompleteNativeLogin?:boolean;verificationAction?:AccountVerificationAction;requiresGoogleVerification?:boolean;}
export interface AgyLoginView {
  loginId:string;accountId:string;label:string;state:AgyLoginState;createdAt:number;updatedAt:number;
  account?:AgyLoginAccountStatus;expiresAt:number;serverNow:number;url?:string;credentialSaved:boolean;error?:AgyLoginError;transport?:'native-cli';repair?:boolean;expectedEmail?:string;
}
export const agyLoginActive=(state?:string)=>['starting','waiting','submitting','cancelling'].includes(state||'');
/** Strip terminal decoration BEFORE URL recognition. CDE auth colors its URL even
 * with NO_COLOR=1; an ESC reset otherwise becomes part of OAuth state. */
export function stripAuthAnsi(s:string):string {
  return s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
}
export function nativeLoginUrl(buffer:string):string|undefined {
  // Require the URL to end at a delimiter, rather than accepting a partial chunk.
  const clean=stripAuthAnsi(buffer);
  for(const match of clean.matchAll(/https:\/\/accounts\.google\.com\/[^\s\x00-\x1f\x7f<>"']+(?=[\s\x00-\x1f\x7f<>"'])/g)){
    try{const u=new URL(match[0]),p=u.searchParams;
      if(u.username||u.password||u.port||u.hash||!['/o/oauth2/v2/auth','/o/oauth2/auth'].includes(u.pathname))continue;
      if(['client_id','state','code_challenge','code_challenge_method','redirect_uri','response_type'].some(k=>p.getAll(k).length!==1||!p.get(k)))continue;
      if(p.get('response_type')!=='code'||p.get('code_challenge_method')!=='S256')continue;
      if([...p.values()].some(v=>/[\x00-\x1f\x7f]/.test(v)))continue;
      const redirect=new URL(p.get('redirect_uri')!);if(redirect.origin!=='https://antigravity.google'||redirect.pathname!=='/oauth-callback')continue;
      return u.href;
    }catch{}
  }
}
export class AgyLoginInputError extends Error {constructor(readonly code:string,message:string){super(message);}}
/** The Google code is opaque. Only unwrap clipboard whitespace; never decode,
 * lowercase or otherwise rewrite it. A pasted callback URL must match this flow. */
export function loginCode(input:string,authUrl:string):string {
  const text=input.trim();if(!text||text.length>8192)throw new AgyLoginInputError('invalid_input','请粘贴授权页面中间的完整授权码。');
  let code=text;
  if(/^https?:\/\//i.test(text)){
    let callback:URL;try{callback=new URL(text);}catch{throw new AgyLoginInputError('invalid_input','回调地址格式不正确。');}
    const expected=new URL(new URL(authUrl).searchParams.get('redirect_uri')!);
    if(callback.origin!==expected.origin||callback.pathname!==expected.pathname||callback.username||callback.password||callback.hash)throw new AgyLoginInputError('wrong_callback','请粘贴 Google Antigravity 授权成功页面的回调地址，而不是登录链接。');
    const p=callback.searchParams;
    if(p.getAll('state').length!==1||p.get('state')!==new URL(authUrl).searchParams.get('state'))throw new AgyLoginInputError('state_mismatch','这段回调属于另一次登录。请使用当前登录链接重新授权，不要混用旧码。');
    if(p.has('error'))throw new AgyLoginInputError('access_denied','Google 未批准本次授权，请重新打开当前链接确认授权。');
    if(p.getAll('code').length!==1)throw new AgyLoginInputError('missing_code','回调地址里没有唯一的授权码，请复制页面中间的授权码。');
    code=p.get('code')||'';
  }else if(/^4\//.test(code)){code=code.replace(/[\r\n\t ]+/g,'');}
  if(!/^[A-Za-z0-9._~+/=-]{4,8192}$/.test(code))throw new AgyLoginInputError('invalid_input','授权码含有不支持的字符。请点官方页面的 Copy to Clipboard 后粘贴，不要附带说明文字。');
  return code;
}
export function redactAuthError(value:unknown,secrets:string[]=[]):string {
  let s=stripAuthAnsi(String(value));for(const secret of secrets)if(secret)s=s.split(secret).join('[已隐藏]');
  return s.replace(/https?:\/\/[^\s"'<>]+/gi,'[URL已隐藏]')
    .replace(/\bBearer\s+\S+/gi,'Bearer [已隐藏]')
    .replace(/\b(?:4\/[A-Za-z0-9._~+\/=-]{4,}|ya29\.[\w.-]+|1\/\/[\w.-]+)/g,'[凭据已隐藏]')
    .replace(/((?:access_token|refresh_token|id_token|client_secret|code_verifier|authorization_code|code)["'\s]*[:=]["'\s]*)[^\s,"'}]+/gi,'$1[已隐藏]')
    .replace(/[A-Za-z0-9_+/.=-]{48,}/g,'[长值已隐藏]').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').slice(-1200);
}
export function nativeLoginFailure(output:unknown,exitCode:number|null,signal?:string|null):AgyLoginError {
  const raw=String(output),detail=redactAuthError(raw).split('\n').filter(l=>/error|failed|invalid|denied|timeout|timed out|expired|refused|unavailable/i.test(l)).slice(-4).join('\n').slice(0,700);
  if(/without a saved runtime credential/i.test(raw))return {code:'credential_unconfirmed',message:'普通 CLI 未确认运行凭据已保存，账号没有被标记为可用。',detail};
  if(/invalid_grant|invalid.*(?:authorization|auth) code|malformed.*code|code.*(?:expired|already.*used)|code_verifier|PKCE/i.test(raw))return {code:'invalid_grant',message:'Google 拒绝了授权码：可能已过期、已使用，或不属于当前登录。请重新获取链接并授权。',detail};
  if(/access_denied|authorization denied|user denied/i.test(raw))return {code:'access_denied',message:'本次授权被拒绝，请重新打开授权链接并确认所需权限。',detail};
  if(/failed.*(?:save|persist|write)|ENOSPC|EACCES|read-only file system/i.test(raw))return {code:'credential_save_failed',message:'原生程序未能保存凭据，请检查 Mac 的磁盘空间和账号目录权限。',detail};
  if(/timeout|timed out|deadline exceeded|ECONN|ENOTFOUND|connection|TLS|EOF|proxy|503|502|504/i.test(raw))return {code:'network_error',message:'登录时的网络请求失败。请检查 wn 通道，再重新获取链接授权；不会自动重复兑换旧码。',detail};
  if(/redirect_uri_mismatch|invalid_client|unauthorized_client/i.test(raw))return {code:'oauth_configuration',message:'Google 拒绝了当前 CLI 的 OAuth 配置，需要检查原生客户端版本或回调配置。',detail};
  return {code:'native_failed',message:`原生登录进程未成功完成（${signal?'信号 '+signal:'退出码 '+String(exitCode)}）。请查看详情后重新获取链接。`,...(detail?{detail}:{})};
}
