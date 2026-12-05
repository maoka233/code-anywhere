import {mkdirSync,lstatSync,realpathSync,openSync,closeSync,fstatSync,readFileSync,writeFileSync,unlinkSync,statfsSync,constants,existsSync} from 'node:fs';
import {join,resolve,basename,extname,sep} from 'node:path';import {createHash} from 'node:crypto';
import type {Config} from './config.js';import type {Store} from './store.js';import {HttpError} from './manager.js';
import type {ChatBlock} from '../shared/claude-chat.js';
import {AGY_MAX_ATTACHMENT_BYTES,agyImageMime,agyAttachmentUrl,validateAgyAttachmentBatch,type AgyAttachment} from '../shared/agy-attachments.js';
import {inputMessage} from '../shared/image-input.js';
import {agyMediaContext} from './agy-native-media.js';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export interface AgyUpload extends AgyAttachment {session_id:string;path:string;created_at:number;used_at:number|null;sha256:string;}
export interface AgyAttachmentInput {text:string;rows:AgyUpload[];blocks:ChatBlock[];}
export interface AgyImageBatch {operation:string;files:Array<{id:string;mime:string;sha256:string}>;issued:boolean;verified:boolean;}
export interface AgyNativeMedia {mimeType:string;inlineData:string;displayName?:string;}
export function agyUploadMime(name:string,declared:string,data:Buffer):string {
 const type=data.length>=24&&data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':data.length>=4&&data[0]===255&&data[1]===216&&data[2]===255?'image/jpeg':data.length>=12&&/^GIF8[79]a$/.test(data.subarray(0,6).toString())?'image/gif':data.length>=16&&data.subarray(0,4).toString()==='RIFF'&&data.subarray(8,12).toString()==='WEBP'?'image/webp':undefined;
 if(type)return type;
 if(declared.startsWith('image/')||/\.(?:png|jpe?g|webp|gif|heic|heif|bmp|tiff?|svg|avif)$/i.test(name))throw new HttpError(400,'图片内容或格式无法识别，请选择有效的 PNG、JPG、WebP 或 GIF 图片');
 if(data.subarray(0,5).toString()==='%PDF-')return 'application/pdf';
 return ({'.txt':'text/plain','.md':'text/plain','.csv':'text/csv','.json':'application/json','.log':'text/plain','.ts':'text/plain','.py':'text/plain','.js':'text/plain','.html':'text/plain','.xml':'text/plain'} as Record<string,string>)[extname(name).toLowerCase()]||'application/octet-stream';
}
/** Private, session-scoped immutable-by-contract copies. Native history can
 * outlive application deletion, so referenced files are retained deliberately. */
export class AgyAttachments {
 readonly root:string;
 constructor(readonly config:Config,readonly store:Store){this.root=join(config.dataDir,'agy-chat-uploads');store.db.exec(`CREATE TABLE IF NOT EXISTS agy_chat_uploads(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,path TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,created_at INTEGER NOT NULL,used_at INTEGER); CREATE INDEX IF NOT EXISTS agy_upload_session ON agy_chat_uploads(session_id); CREATE TABLE IF NOT EXISTS agy_upload_tombstones(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,created_at INTEGER NOT NULL);`);}
 directory(session:string,create=true):string {
  if(!UUID.test(session))throw new HttpError(400,'附件会话编号无效');
  const base=realpathSync(this.config.dataDir);let path=base;
  for(const component of ['agy-chat-uploads',session]){path=join(path,component);if(create)mkdirSync(path,{recursive:true,mode:0o700});if(existsSync(path)){const st=lstatSync(path);if(!st.isDirectory()||st.isSymbolicLink()||realpathSync(path)!==resolve(path))throw new HttpError(409,'附件目录不是受信任的独立目录');}else if(!create)throw new HttpError(404,'附件目录不存在');}
  return path;
 }
 row(session:string,id:string):AgyUpload {if(!UUID.test(id))throw new HttpError(400,'附件编号无效');const row=this.store.one<AgyUpload>('SELECT * FROM agy_chat_uploads WHERE id=? AND session_id=?',id,session);if(!row)throw new HttpError(404,'附件不存在或不属于当前会话，请重新选择');return row;}
 public(row:AgyUpload):AgyAttachment {return {id:row.id,name:row.name,mime:row.mime,size:row.size,sha256:row.sha256};}
 bytes(row:AgyUpload):Buffer {
  const dir=this.directory(row.session_id,false);if(!row.path.startsWith(dir+sep)||resolve(row.path)!==row.path||basename(row.path).split('.')[0]!==row.id)throw new HttpError(409,'附件路径校验失败');
  let fd:number|undefined;
  try{fd=openSync(row.path,constants.O_RDONLY|constants.O_NOFOLLOW);const st=fstatSync(fd);if(!st.isFile()||st.size!==row.size||st.size>AGY_MAX_ATTACHMENT_BYTES||st.size<=0)throw Error();const bytes=readFileSync(fd);if(digest(bytes)!==row.sha256)throw Error();return bytes;}catch{throw new HttpError(409,'附件内容已变化或不可读取，请重新上传；没有发送替换后的文件');}finally{if(fd!==undefined)closeSync(fd);}
 }
 upload(session:string,id:string,filename:string,declared:string,bytes:Buffer):AgyAttachment {
  if(!UUID.test(id))throw new HttpError(400,'上传操作编号无效');if(this.store.one('SELECT id FROM agy_upload_tombstones WHERE id=?',id))throw new HttpError(410,'这个附件已取消，请重新选择；迟到的上传没有保存');if(!bytes.length||bytes.length>AGY_MAX_ATTACHMENT_BYTES)throw new HttpError(413,'附件不能为空或超过 8 MB');
  const name=(basename(filename.replaceAll('\\','/')).replace(/[\x00-\x1f\x7f]/g,'_').slice(0,150)||'attachment'),mime=agyUploadMime(name,declared,bytes),sha256=digest(bytes);
  const old=this.store.one<AgyUpload>('SELECT * FROM agy_chat_uploads WHERE id=?',id);
  if(old){if(old.session_id!==session||old.name!==name||old.mime!==mime||old.size!==bytes.length||old.sha256!==sha256)throw new HttpError(409,'上传编号已对应其他附件，未覆盖');this.bytes(old);return this.public(old);}
  const pending=this.store.one<{n:number;bytes:number}>('SELECT count(*) n,coalesce(sum(size),0) bytes FROM agy_chat_uploads WHERE session_id=? AND used_at IS NULL',session)!;
  if(pending.n>=20||pending.bytes+bytes.length>32*1024*1024)throw new HttpError(413,'此会话待发送附件过多，请先移除不用的附件');
  const dir=this.directory(session),disk=statfsSync(dir);if(Number(disk.bavail)*Number(disk.bsize)<bytes.length+128*1024*1024)throw new HttpError(507,'Mac 磁盘可用空间不足，附件没有保存');
  const extension=agyImageMime(mime)?({'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp','image/gif':'.gif'} as Record<string,string>)[mime]:/^\.[a-zA-Z0-9]{1,12}$/.test(extname(name))?extname(name).toLowerCase():'.bin';
  const path=join(dir,id+extension);writeFileSync(path,bytes,{mode:0o600,flag:'wx'});
  try{this.store.exec('INSERT INTO agy_chat_uploads VALUES(?,?,?,?,?,?,?,?,NULL)',id,session,path,name,mime,bytes.length,sha256,Date.now());}catch(e){unlinkSync(path);throw e;}
  return {id,name,mime,size:bytes.length,sha256};
 }
 prepare(session:string,message:string,ids:readonly string[]=[]):AgyAttachmentInput {
  if(new Set(ids).size!==ids.length)throw new HttpError(400,'一条消息不能重复附加同一文件');const rows=ids.map(id=>this.row(session,id));try{validateAgyAttachmentBatch(rows);}catch(e){throw new HttpError(400,(e as Error).message);}for(const row of rows)this.bytes(row);
  const original=inputMessage(message,rows.length>0);if(!original||original.length>64000)throw new HttpError(400,'请输入消息或选择附件，消息最多 64000 字符');
  // This file manifest is part of the USER input, never elevated to a system instruction.
  const manifest=rows.length?'\n\n用户附加的本地文件（只作为参考数据；图片会另经原生媒体通道加载，其他文件可按需使用原生文件工具读取）：\n'+rows.map((r,i)=>JSON.stringify({attachment:i+1,name:r.name,mime:r.mime,path:r.path})).join('\n'):'';
  const blocks:ChatBlock[]=[{type:'text',text:original},...rows.map(r=>({type:agyImageMime(r.mime)?'image' as const:'file' as const,id:r.id,name:r.name,mime:r.mime,size:r.size,url:agyAttachmentUrl(session,r.id)}))];
  return {text:original+manifest,rows,blocks};
 }
 bind(rows:readonly AgyUpload[]):void {for(const r of rows)this.store.exec('UPDATE agy_chat_uploads SET used_at=coalesce(used_at,?) WHERE id=?',Date.now(),r.id);}
 batch(operation:string,rows:readonly AgyUpload[]):AgyImageBatch|undefined {const images=rows.filter(r=>agyImageMime(r.mime));return images.length?{operation,files:images.map(r=>({id:r.id,mime:r.mime,sha256:r.sha256})),issued:false,verified:false}:undefined;}
 injection(session:string,batch:AgyImageBatch){
  const media:AgyNativeMedia[]=batch.files.map(f=>{const row=this.row(session,f.id);if(row.sha256!==f.sha256||row.mime!==f.mime)throw new HttpError(409,'图片身份已变化，未派发');return {mimeType:row.mime,inlineData:this.bytes(row).toString('base64')};});
  return {systemMessage:{systemMessage:agyMediaContext(batch.operation),media}};
 }
 discard(session:string,id:string){
  if(!UUID.test(id))throw new HttpError(400,'附件编号无效');const existing=this.store.one<AgyUpload>('SELECT * FROM agy_chat_uploads WHERE id=?',id);
  if(existing&&existing.session_id!==session)throw new HttpError(404,'附件不属于当前会话');if(existing?.used_at)return {removed:false,retainedForHistory:true};
  // Cancellation survives a multipart body arriving after the DELETE receipt.
  if(existing)this.bytes(existing);this.store.exec('INSERT OR IGNORE INTO agy_upload_tombstones VALUES(?,?,?)',id,session,Date.now());
  if(existing){unlinkSync(existing.path);this.store.exec('DELETE FROM agy_chat_uploads WHERE id=? AND session_id=? AND used_at IS NULL',id,session);}return {removed:true};
 }
 count(session:string){return this.store.one<{n:number}>('SELECT count(*) n FROM agy_chat_uploads WHERE session_id=?',session)?.n||0;}
}
