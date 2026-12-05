import type {FastifyRequest} from 'fastify';
import type {Config} from './config.js';
import {HttpError} from './manager.js';

const loopback=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
/** Only explicitly configured public hosts may redirect to their own HTTPS origin.
 * The primary origin owns new pairing links; registered aliases keep existing
 * entries working. Never derive destinations from unregistered Host/Forwarded
 * input. Local Mac UI stays on HTTP; unsafe requests are never replayed. */
export function publicEntry(req:FastifyRequest,config:Config){
  const targets=[config.publicOrigin,...(config.publicOriginAliases||[])].filter(Boolean).map(origin=>new URL(origin));
  const target=targets.find(origin=>origin.protocol==='https:'&&req.headers.host?.toLowerCase()===origin.host.toLowerCase());
  if(!target)return {matches:false,https:false,redirect:null as string|null};
  const matches=true;
  const forwarded=req.headers['x-forwarded-proto'];
  const fromLoopback=loopback.has(req.socket.remoteAddress||req.ip);
  const protocol=fromLoopback&&(forwarded==='http'||forwarded==='https')?forwarded:req.protocol;
  const https=protocol==='https';
  const redirect=!https&&['GET','HEAD'].includes(req.method)?target.origin+(req.url.startsWith('/')&&!req.url.startsWith('//')?req.url:'/'):null;
  return {matches,https,redirect};
}
export class OriginMismatchError extends HttpError {
  readonly code='ORIGIN_MISMATCH';
  constructor(public publicOrigin:string,origin:string){
    let downgrade=false;
    try{const actual=new URL(origin),expected=new URL(publicOrigin);downgrade=actual.protocol==='http:'&&expected.protocol==='https:'&&actual.hostname===expected.hostname;}catch{}
    super(403,downgrade?'当前页面使用 HTTP，请打开 HTTPS 入口后重新连接。配对码尚未使用。':'当前页面地址不在此 Mac 的允许入口中，请使用正确的连接入口。');
  }
}
