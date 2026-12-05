import {useEffect,useRef,useState} from 'react';
import {agyImageMime,validateAgyAttachmentBatch,type AgyAttachment} from '../shared/agy-attachments.js';
import {prepareClaudeAttachments} from './claude-attachments.js';
export interface AgyDraftAttachment extends AgyAttachment {state:'uploading'|'ready'|'failed';progress?:number;error?:string;}
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
const key=(id:string)=>'pa.agy.attachments.'+id,uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function readAgyAttachments(storage:Pick<Storage,'getItem'>,id:string):AgyDraftAttachment[]{
 if(!id)return [];try{const value=JSON.parse(storage.getItem(key(id))||'[]');if(!Array.isArray(value)||value.length>5)return [];const rows=value.filter(v=>v&&uuid.test(v.id)&&typeof v.name==='string'&&v.name.length<=200&&typeof v.mime==='string'&&['ready','uploading','failed'].includes(v.state));validateAgyAttachmentBatch(rows);return rows;}catch{return [];}
}
/** Real upload progress, distinct from the server's successful save receipt. */
export function uploadAgyFile(session:string,id:string,file:File,progress:(value:number)=>void,signal:AbortSignal):Promise<AgyAttachment>{
 return new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest(),cancel=()=>xhr.abort();let done=false;const finish=(error?:Error,value?:AgyAttachment)=>{if(done)return;done=true;signal.removeEventListener('abort',cancel);error?reject(error):resolve(value!);};
  xhr.open('POST',`/api/agy-chat/${encodeURIComponent(session)}/uploads?upload_id=${encodeURIComponent(id)}`);xhr.withCredentials=true;xhr.timeout=120000;
  xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.min(100,Math.round(e.loaded/e.total*100)));};
  xhr.onload=()=>{let value:any;try{value=JSON.parse(xhr.responseText);}catch{return finish(Error('附件保存回执无法读取，请重试；不会重复创建文件'));}if(xhr.status<200||xhr.status>=300)return finish(Error(value.error||'附件上传失败'));if(!value||value.id!==id||typeof value.name!=='string'||typeof value.mime!=='string'||!Number.isSafeInteger(value.size))return finish(Error('附件保存回执不一致，请重新选择'));finish(undefined,value);};
  xhr.onerror=()=>finish(Error('附件上传连接中断，可重试同一附件'));xhr.ontimeout=()=>finish(Error('附件上传超时，可重试同一附件'));xhr.onabort=()=>finish(Error('附件上传已取消'));
  signal.addEventListener('abort',cancel,{once:true});if(signal.aborted){finish(Error('附件上传已取消'));return;}const form=new FormData();form.append('file',file);xhr.send(form);
 });
}
export function useAgyAttachments(sessionId:string,options:{api:Api;blocked:boolean;deleted:(id:string)=>boolean;onError:(text:string)=>void}){
 const active=useRef(sessionId),opts=useRef(options),mounted=useRef(true),cache=useRef(new Map<string,AgyDraftAttachment[]>()),queues=useRef(new Map<string,Promise<void>>()),files=useRef(new Map<string,File>()),controllers=useRef(new Map<string,AbortController>()),previews=useRef(new Map<string,string>());
 active.current=sessionId;opts.current=options;const [items,setItems]=useState<AgyDraftAttachment[]>(()=>readAgyAttachments(localStorage,sessionId));
 const read=(id:string)=>{if(!cache.current.has(id))cache.current.set(id,readAgyAttachments(localStorage,id));return cache.current.get(id)!;};
 const save=(id:string,rows:AgyDraftAttachment[])=>{cache.current.set(id,rows);try{if(rows.length)localStorage.setItem(key(id),JSON.stringify(rows));else localStorage.removeItem(key(id));}catch{if(active.current===id)opts.current.onError('附件已准备，但浏览器无法保存草稿，请勿刷新后直接重发');}if(mounted.current&&active.current===id)setItems(rows);};
 const update=(id:string,aid:string,patch:Partial<AgyDraftAttachment>)=>save(id,read(id).map(a=>a.id===aid?{...a,...patch}:a));
 const release=(id:string)=>{controllers.current.get(id)?.abort();controllers.current.delete(id);files.current.delete(id);const url=previews.current.get(id);if(url)URL.revokeObjectURL(url);previews.current.delete(id);};
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;for(const c of controllers.current.values())c.abort();for(const url of previews.current.values())URL.revokeObjectURL(url);};},[]);
 useEffect(()=>{setItems(read(sessionId));if(!sessionId)return;let cancelled=false;
  for(const row of read(sessionId))if(row.state!=='ready'&&!controllers.current.has(row.id))void options.api<AgyAttachment>(`/agy-chat/${sessionId}/uploads/${row.id}/metadata`).then(v=>{if(!cancelled&&read(sessionId).some(a=>a.id===row.id))update(sessionId,row.id,{...v,state:'ready',error:undefined,progress:100});}).catch(()=>{if(!cancelled&&read(sessionId).some(a=>a.id===row.id))update(sessionId,row.id,{state:'failed',error:'附件尚未完整保存，请重新选择文件或重试'});});
  return()=>{cancelled=true;};
 },[sessionId]);
 function enqueue(session:string,aid:string):Promise<void>{
  const prior=queues.current.get(session)||Promise.resolve();const job=prior.then(async()=>{
   const file=files.current.get(aid);if(!file||opts.current.deleted(session)||!read(session).some(a=>a.id===aid))return;
   const control=new AbortController();controllers.current.set(aid,control);const valid=()=>!opts.current.deleted(session)&&read(session).some(a=>a.id===aid)&&!control.signal.aborted;
   try{const row=await uploadAgyFile(session,aid,file,p=>{if(valid())update(session,aid,{progress:p});},control.signal);if(valid()){if(file.type.startsWith('image/')&&!agyImageMime(row.mime))throw Error('图片未能被服务器识别');update(session,aid,{...row,state:'ready',progress:100,error:undefined});release(aid);}}
   catch(e){if(valid()){update(session,aid,{state:'failed',error:(e as Error).message});if(active.current===session)opts.current.onError((e as Error).message);}}
   finally{if(controllers.current.get(aid)===control)controllers.current.delete(aid);}
  }).finally(()=>{if(queues.current.get(session)===job)queues.current.delete(session);});queues.current.set(session,job);return job;
 }
 async function upload(list:FileList|File[]|null){const id=active.current;if(!id||!list?.length||opts.current.blocked||opts.current.deleted(id))return;let prepared:File[];
  try{prepared=prepareClaudeAttachments(Array.from(list));validateAgyAttachmentBatch([...read(id),...prepared]);}catch(e){opts.current.onError((e as Error).message);return;}
  const added=prepared.map(file=>{const aid=crypto.randomUUID();files.current.set(aid,file);if(file.type.startsWith('image/'))previews.current.set(aid,URL.createObjectURL(file));return {id:aid,name:file.name,mime:file.type||'application/octet-stream',size:file.size,state:'uploading' as const,progress:0};});save(id,[...read(id),...added]);await Promise.all(added.map(a=>enqueue(id,a.id)));
 }
 function remove(aid:string){const id=active.current;if(opts.current.blocked)return;release(aid);save(id,read(id).filter(a=>a.id!==aid));void opts.current.api(`/agy-chat/${id}/uploads/${aid}`,undefined,'DELETE').catch(()=>{});}
 function retry(aid:string){const id=active.current;if(opts.current.blocked)return;if(!files.current.has(aid)){opts.current.onError('请重新选择该文件，浏览器刷新后不会保留文件原始数据');return;}update(id,aid,{state:'uploading',progress:0,error:undefined});void enqueue(id,aid);}
 function clearSent(ids:readonly string[],session=active.current){for(const id of ids)release(id);save(session,read(session).filter(a=>!ids.includes(a.id)));}
 function restore(rows:readonly AgyAttachment[],session=active.current){try{validateAgyAttachmentBatch(rows);}catch(e){opts.current.onError((e as Error).message);return;}for(const row of read(session))release(row.id);save(session,rows.map(row=>({...row,state:'ready',progress:100})));}
 return {attachments:items,upload,remove,retry,clearSent,restore,preview:(id:string)=>previews.current.get(id),blocked:()=>read(active.current).some(a=>a.state!=='ready'),uploading:items.some(a=>a.state==='uploading')};
}
