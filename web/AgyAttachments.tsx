import React,{useState} from 'react';import {FileText,X,RotateCcw,LoaderCircle,Download} from 'lucide-react';
import {Modal} from './Modal.js';import type {AgyDraftAttachment} from './agy-attachments.js';
import {agyImageMime,agyAttachmentUrl} from '../shared/agy-attachments.js';
const size=(n:number)=>n>=1024*1024?(n/1024/1024).toFixed(1)+' MB':Math.max(1,Math.ceil(n/1024))+' KB';
export function AgyAttachments({session,items,disabled,onRemove,onRetry,preview,running=false}:{session:string;items:AgyDraftAttachment[];disabled:boolean;onRemove:(id:string)=>void;onRetry:(id:string)=>void;preview:(id:string)=>string|undefined;running?:boolean}){
 const [opened,setOpened]=useState<string|null>(null),selected=items.find(a=>a.id===opened);
 if(!items.length)return null;
 return <><div className="agy-attachments" aria-label="Antigravity 待发送附件">{items.map(item=>{const image=agyImageMime(item.mime),url=preview(item.id)||(item.state==='ready'?agyAttachmentUrl(session,item.id):undefined);return <div key={item.id} className={'agy-attachment '+(item.state==='failed'?'has-error':'')} data-attachment-id={item.id}>
  <button type="button" className="agy-attachment-preview" aria-label={'预览附件：'+item.name} disabled={!image||!url} onClick={()=>setOpened(item.id)}>{image&&url?<img src={url} alt={item.name}/>:<FileText size={23}/>}</button>
  <div className="agy-attachment-info"><strong title={item.name}>{item.name}</strong><small>{item.state==='uploading'?<><LoaderCircle size={12} className="spin"/>{item.progress===100?'正在保存…':'正在上传 '+(item.progress||0)+'%'}</>:item.state==='failed'?item.error||'上传失败':size(item.size)+(image?' · 图片':' · 文件')}</small>{item.state==='uploading'&&<progress aria-label={item.name+' 上传进度'} max={100} value={item.progress||0}/>}</div>
  {item.state==='failed'&&<button type="button" className="cc-icon" aria-label={'重试上传：'+item.name} disabled={disabled} onClick={()=>onRetry(item.id)}><RotateCcw size={15}/></button>}
  <button type="button" className="cc-icon" aria-label={'移除附件：'+item.name} disabled={disabled} onClick={()=>onRemove(item.id)}><X size={15}/></button>
 </div>;})}</div><p className="agy-attachment-hint">{running?'附件保留在下一轮草稿，当前任务结束后再发送。':'最多 5 个附件，合计 8 MB。图片支持 PNG、JPG、WebP、GIF。'}</p>
 {selected&&<Modal title={selected.name} onClose={()=>setOpened(null)} className="agy-image-preview-modal"><img src={preview(selected.id)||agyAttachmentUrl(session,selected.id)} alt={selected.name}/>{selected.state==='ready'&&<a className="outline" href={agyAttachmentUrl(session,selected.id)} download={selected.name}><Download size={16}/>保存图片</a>}</Modal>}</>;
}
