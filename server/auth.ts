import { randomBytes } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { Store, hash, uid } from './store.js';
import { HttpError } from './manager.js';
import type { Config } from './config.js';
import {OriginMismatchError} from './entry-origin.js';
export const COOKIE='pi_anywhere_device';
export function newPairCode(store:Store,config:Config){
  const code=randomBytes(12).toString('base64url');const now=Date.now();
  store.exec('DELETE FROM pairing WHERE expires_at<?',now);store.exec('INSERT INTO pairing(code_hash,expires_at,created_at) VALUES(?,?,?)',hash(code),now+15*60000,now);
  const origin=config.publicOrigin||`http://127.0.0.1:${config.port}`;
  const path=join(config.dataDir,'pairing.txt');
  writeFileSync(path,`Pi Anywhere — 有效 15 分钟，仅可使用一次。\n\n${origin}/#pair=${code}\n\n配对码：${code}\n`,{mode:0o600});chmodSync(path,0o600);
  return {code,url:`${origin}/#pair=${code}`,expires_at:now+15*60000};
}
export class Auth {
  attempts=new Map<string,{count:number;reset:number}>();
  constructor(public store:Store,public config:Config){}
  origin(req:FastifyRequest){
    const origin=req.headers.origin;
    const allowed=[this.config.publicOrigin,...(this.config.publicOriginAliases||[]),`http://127.0.0.1:${this.config.port}`,`http://localhost:${this.config.port}`].filter(Boolean);
    if(origin&&!allowed.includes(origin))throw new OriginMismatchError(this.config.publicOrigin,origin);
    if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!origin&&!req.headers.authorization)throw new HttpError(403,'控制请求缺少 Origin');
  }
  pair(req:FastifyRequest,code:string,name:string){
    const now=Date.now(),key=req.ip;const a=this.attempts.get(key);if(a&&a.reset>now&&a.count>=10)throw new HttpError(429,'尝试过于频繁，请稍后重试');
    this.attempts.set(key,{count:a&&a.reset>now?a.count+1:1,reset:a&&a.reset>now?a.reset:now+5*60000});
    const token=randomBytes(32).toString('base64url'),id=uid();
    this.store.transaction(()=>{const row=this.store.one<any>('SELECT * FROM pairing WHERE code_hash=? AND expires_at>?',hash(code),now);if(!row)throw new HttpError(401,'配对码无效或已过期，请在 Mac 上生成新的配对码');this.store.exec('DELETE FROM pairing WHERE code_hash=?',hash(code));this.store.exec('INSERT INTO devices VALUES(?,?,?,?,?,?)',id,hash(token),name||'我的设备',now,now+90*86400000,now);});
    this.attempts.delete(key);return {token,id};
  }
  device(req:FastifyRequest){const token=req.cookies[COOKIE]||(req.headers.authorization?.startsWith('Bearer ')?req.headers.authorization.slice(7):'');if(!token)throw new HttpError(401,'请先连接你的 Mac');const row=this.store.one<any>('SELECT id,name,created_at,expires_at,last_seen FROM devices WHERE token_hash=? AND expires_at>?',hash(token),Date.now());if(!row)throw new HttpError(401,'设备授权已过期，请重新配对');if(Date.now()-row.last_seen>60000)this.store.exec('UPDATE devices SET last_seen=? WHERE id=?',Date.now(),row.id);return row;}
}
