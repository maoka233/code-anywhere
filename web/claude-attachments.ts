import {useEffect,useRef,useState} from 'react';
import {isImageMime} from '../shared/image-input.js';
export interface ClaudeAttachment {id:string;name:string;mime:string;size:number;}
const maxFiles=5,maxBytes=8*1024*1024,key=(id:string)=>'pa.chat.attachments.'+id;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Browsers may call clipboard images "image" or "blob". Keep real bytes and
 * MIME, but provide a usable filename for the existing native upload path. */
export function prepareClaudeAttachments(files:File[]):File[]{
 return files.map(file=>{
  if(!file.type.startsWith('image/'))return file;
  if(!isImageMime(file.type))throw Error('这种图片格式暂不支持，请使用 PNG、JPG、WebP 或 GIF');
  const extension=({'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'} as Record<string,string>)[file.type];
  const matching=file.type==='image/jpeg'?/\.jpe?g$/i.test(file.name):file.name.toLowerCase().endsWith('.'+extension);
  return matching?file:new File([file],(file.name.replace(/\.[^.]+$/,'')||'image')+'.'+extension,{type:file.type,lastModified:file.lastModified});
 });
}
export function validateClaudeAttachments(existing:readonly {size:number}[],incoming:readonly {size:number}[]){
 if(existing.length+incoming.length>maxFiles||[...existing,...incoming].reduce((n,f)=>n+f.size,0)>maxBytes)throw Error('每条消息最多 5 个附件，合计 8 MB');
}
export function readClaudeAttachments(storage:Pick<Storage,'getItem'>,id:string):ClaudeAttachment[]{
 if(!id)return [];try{const rows=JSON.parse(storage.getItem(key(id))||'[]');if(!Array.isArray(rows)||rows.length>maxFiles)return [];
  const valid=rows.filter((v:any)=>v&&typeof v.id==='string'&&uuid.test(v.id)&&typeof v.name==='string'&&typeof v.mime==='string'&&Number.isFinite(v.size)&&v.size>=0);
  validateClaudeAttachments([],valid);return valid;
 }catch{return [];}
}
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
/** Queue uploads per source conversation. A late upload can neither replace a
 * newer batch nor land in another conversation after the user switches. */
export function useClaudeAttachments(sessionId:string,options:{api:Api;blocked:boolean;deleted:(id:string)=>boolean;onError:(message:string)=>void}){
 const active=useRef(sessionId),opts=useRef(options),mounted=useRef(true),cache=useRef(new Map<string,ClaudeAttachment[]>()),queues=useRef(new Map<string,Promise<void>>()),counts=useRef(new Map<string,number>()),epochs=useRef(new Map<string,number>());
 active.current=sessionId;opts.current=options;
 const [items,setItems]=useState<ClaudeAttachment[]>(()=>readClaudeAttachments(localStorage,sessionId)),[,refresh]=useState(0);
 const read=(id:string)=>{if(!cache.current.has(id))cache.current.set(id,readClaudeAttachments(localStorage,id));return cache.current.get(id)!;};
 const persist=(id:string,value:ClaudeAttachment[])=>{
  cache.current.set(id,value);
  try{if(value.length)localStorage.setItem(key(id),JSON.stringify(value));else localStorage.removeItem(key(id));}catch{if(active.current===id)opts.current.onError('附件已上传，但浏览器未能保存草稿；请勿在发送前刷新页面');}
  if(mounted.current&&active.current===id)setItems(value);
 };
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{setItems(read(sessionId));},[sessionId]);
 function clear(id=active.current){epochs.current.set(id,(epochs.current.get(id)||0)+1);persist(id,[]);}
 function remove(id:string){if(opts.current.blocked)return;persist(active.current,read(active.current).filter(a=>a.id!==id));}
 function upload(list:FileList|File[]|null):Promise<void>{
  const id=active.current;if(!id||!list?.length||opts.current.blocked||opts.current.deleted(id))return Promise.resolve();
  let files:File[];try{files=prepareClaudeAttachments(Array.from(list));}catch(e:any){opts.current.onError(e.message);return Promise.resolve();}
  const epoch=epochs.current.get(id)||0,valid=()=>!opts.current.deleted(id)&&(epochs.current.get(id)||0)===epoch;
  counts.current.set(id,(counts.current.get(id)||0)+1);refresh(v=>v+1);
  const prior=queues.current.get(id)||Promise.resolve();
  const job=prior.then(async()=>{
   if(!valid())return;validateClaudeAttachments(read(id),files);
   for(const file of files){
    if(!valid())return;const form=new FormData();form.append('file',file);
    const attachment=await opts.current.api<ClaudeAttachment>('/claude-chat/'+id+'/uploads',form);
    if(!valid())return;
    if(file.type.startsWith('image/')&&!isImageMime(attachment.mime))throw Error('图片未能识别，请重新复制图片或换用 PNG、JPG、WebP、GIF 文件');
    persist(id,[...read(id),attachment]);
   }
  }).catch((e:any)=>{if(valid()&&mounted.current&&active.current===id)opts.current.onError(e.message||'附件上传失败，请重试');}).finally(()=>{
   counts.current.set(id,Math.max(0,(counts.current.get(id)||1)-1));if(queues.current.get(id)===job)queues.current.delete(id);if(mounted.current)refresh(v=>v+1);
  });
  queues.current.set(id,job);return job;
 }
 return {attachments:items,uploading:!!counts.current.get(sessionId),busy:()=>!!counts.current.get(active.current),upload,clear,remove};
}
