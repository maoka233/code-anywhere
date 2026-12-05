/** Resolve display URLs against the conversation's Mac workspace, not the web
 * page. This is a UI projection only; the original Pi history stays untouched. */
export interface MediaContext {sessionId:string;workspacePath:string}
export function messageUrl(raw:string,context:MediaContext,kind:'image'|'link'='link'):string {
  if(!raw||/[\u0000-\u001f\u007f]/.test(raw))return '';
  if(/^https?:\/\//i.test(raw))return raw;
  if(kind==='link'&&/^(?:#|mailto:|tel:)/i.test(raw))return raw;
  if(kind==='image'&&/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=\s]+$/i.test(raw))return raw;
  if(/^\/api\/(?:uploads\/|sessions\/)/.test(raw))return raw;
  if(raw.startsWith('//'))return '';
  let path=raw;
  try {
    if(/^file:/i.test(path)){const u=new URL(path);if(u.hostname&&u.hostname!=='localhost')return '';path=decodeURIComponent(u.pathname);}
    else if(/^sandbox:/i.test(path))path=decodeURIComponent(path.slice('sandbox:'.length));
    else {if(/^[a-z][a-z\d+.-]*:/i.test(path))return '';path=decodeURIComponent(path);}
  }catch{return '';}
  if(!context.sessionId||!path)return '';
  // Do not guess where a nonexistent /mnt/data file lives on the Mac. The
  // authenticated file endpoint resolves real relative/absolute paths exactly.
  return `/api/sessions/${encodeURIComponent(context.sessionId)}/file?path=${encodeURIComponent(path)}${kind==='image'?'&preview=1':''}`;
}
export function imageDownloadUrl(src:string):string {
  if(!src.startsWith('/api/'))return src;
  const url=new URL(src,'http://pi.local');url.searchParams.delete('preview');url.searchParams.set('download','1');return url.pathname+url.search;
}
