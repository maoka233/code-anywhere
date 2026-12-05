import type {FastifyInstance} from 'fastify';
import type {Manager} from './manager.js';
import {HttpError} from './manager.js';
import {activeBranch,nativeEntries} from './native-history.js';
import {basename,resolve,sep} from 'node:path';
import {realpathSync,statSync,openSync,readSync,closeSync,createReadStream} from 'node:fs';
import {z} from 'zod';

export function outputImageMime(buf:Buffer):string|undefined {
  if(buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(buf[0]===255&&buf[1]===216&&buf[2]===255)return 'image/jpeg';
  if(buf.subarray(0,4).toString()==='RIFF'&&buf.subarray(8,12).toString()==='WEBP')return 'image/webp';
  if(['GIF87a','GIF89a'].includes(buf.subarray(0,6).toString()))return 'image/gif';
  if(buf.subarray(4,8).toString()==='ftyp'&&/avif|avis/.test(buf.subarray(8,32).toString()))return 'image/avif';
  if(/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(buf.toString('utf8')))return 'image/svg+xml';
}
const inside=(root:string,path:string)=>path===root||path.startsWith(root.endsWith(sep)?root:root+sep);
const disposition=(name:string,inline:boolean)=>`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`;
/** Both routes inherit the application's pairing auth and no-store policy. */
export function registerOutputMedia(app:FastifyInstance,manager:Manager){
 app.get<{Params:{id:string};Querystring:{path:string;preview?:string;download?:string}}>('/api/sessions/:id/file',(req,reply)=>{
  const session=manager.session(req.params.id),workspace=manager.store.workspace(session.workspace_id)!;
  const input=z.string().min(1).max(4000).parse(req.query.path);
  let path:string;try{path=realpathSync(resolve(workspace.path,input));}catch{throw new HttpError(404,'文件不存在，可能已被移动或删除');}
  if(!inside(workspace.path,path))throw new HttpError(403,'只能获取当前工作区内的文件');
  const stat=statSync(path);if(!stat.isFile()||stat.size>20*1024*1024)throw new HttpError(400,'仅支持 20 MB 以内的文件');
  const inline=req.query.preview==='1'&&req.query.download!=='1';
  let mime='application/octet-stream';
  if(inline){const fd=openSync(path,'r');try{const head=Buffer.alloc(4096),length=readSync(fd,head,0,head.length,0);mime=outputImageMime(head.subarray(0,length))||'';}finally{closeSync(fd);}
   if(!mime)throw new HttpError(415,'此文件不能作为图片预览，请下载后查看');
   // SVG can contain active content. Inline images are supported, but direct
   // navigation must not execute SVG scripts in the application's origin.
   if(mime==='image/svg+xml')reply.header('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'");
  }
  return reply.header('Content-Disposition',disposition(basename(path),inline)).type(mime).send(createReadStream(path));
 });
 app.get<{Params:{id:string};Querystring:{entryId?:string;index:string;timestamp?:string;role?:string;toolCallId?:string;download?:string}}>('/api/sessions/:id/image',(req,reply)=>{
  const session=manager.session(req.params.id);
  const query=z.object({entryId:z.string().min(1).max(200).optional(),index:z.coerce.number().int().min(0).max(9999),timestamp:z.coerce.number().finite().optional(),role:z.enum(['user','assistant','toolResult']).optional(),toolCallId:z.string().max(300).optional(),download:z.string().optional()}).parse(req.query);
  const branch=activeBranch(nativeEntries(session.pi_path));
  const candidates=branch.filter(e=>e.type==='message'&&e.message&&(query.entryId?e.id===query.entryId:query.timestamp!==undefined&&e.message.timestamp===query.timestamp&&e.message.role===query.role&&(!query.toolCallId||e.message.toolCallId===query.toolCallId)));
  if(candidates.length!==1)throw new HttpError(404,'这张图片尚未保存或已不在当前会话中，请稍后重新加载');
  const block=(Array.isArray(candidates[0].message.content)?candidates[0].message.content:[]).filter((b:any)=>b&&typeof b==='object')[query.index];
  if(block?.type!=='image'||typeof block.data!=='string')throw new HttpError(404,'这条记录没有可读取的图片');
  if(block.data.length>28*1024*1024)throw new HttpError(413,'图片超过 20 MB 预览限制');
  const bytes=Buffer.from(block.data,'base64'),mime=outputImageMime(bytes);
  if(!mime||mime==='image/svg+xml'||bytes.length>20*1024*1024)throw new HttpError(415,'不支持此图片格式');
  const extension=mime.split('/')[1].replace('jpeg','jpg');
  return reply.header('Content-Disposition',disposition(`pi-image-${candidates[0].id}-${query.index}.${extension}`,query.download!=='1')).type(mime).send(bytes);
 });
}
