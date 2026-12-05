/** Native history diagnostics are retained separately from provider credentials.
 * Do not persist a raw RPC body, transport headers, or challenge/OAuth links. */
export function safeNativeHistoryDetail(value:unknown):string {
 if(typeof value!=='string')return '';
 return value
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
  .replace(/https?:\/\/[^\s<>"']+/gi,'[链接已隐藏]')
  .replace(/\bBearer\s+[^\s"',;]+/gi,'Bearer [已隐藏]')
  .replace(/(["']?(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|secret|api[_-]?key|authorization|cookie|code_verifier|oauth_code)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,'$1[已隐藏]')
  .replace(/\b(?:sk-[\w-]{10,}|AIza[\w-]{20,})/g,'[已隐藏凭据]')
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[邮箱已隐藏]')
  .replace(/[A-Za-z0-9_+/=-]{100,}/g,'[长串已隐藏]')
  .replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,1600);
}
export class NativeAgyHistoryError extends Error {
 readonly code:string;readonly detail:string;readonly retryable=false;
 constructor(readonly method:string,httpStatus:number|undefined,value:unknown){
  const body=value&&typeof value==='object'?value as Record<string,unknown>:{};
  const code=typeof body.code==='string'&&/^[a-z_0-9-]{1,48}$/.test(body.code)?body.code:String(httpStatus||'unknown');
  const detail=safeNativeHistoryDetail(body.message);
  super('原生历史操作 '+method+' 未确认（'+code+'）'+(detail?'：'+detail:'')+'；当前会话未切换');
  this.name='NativeAgyHistoryError';this.code=code;this.detail=detail;
 }
}
