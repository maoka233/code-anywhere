import React,{useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {Image as ImageIcon,Download,ExternalLink,RotateCw,ZoomIn,ZoomOut} from 'lucide-react';
import {Modal} from './Modal.js';
import {imageDownloadUrl} from '../shared/output-media.js';

function ImageViewer({src,name,onClose}:{src:string;name:string;onClose:()=>void}){
 const [zoom,setZoom]=useState(false),[failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
 return createPortal(<Modal title={name||'图片'} onClose={onClose} wide className="media-viewer">
  <div className={'image-viewer-stage'+(zoom?' zoomed':'')}>
   {failed?<div className="image-unavailable" role="status"><ImageIcon/><strong>暂时无法加载图片</strong><span>文件可能已移动，或图片链接已失效。</span><button type="button" className="outline" onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}><RotateCw size={15}/>重新加载</button></div>:<img key={attempt} className="image-full-preview" src={src} alt={name} decoding="async" onError={()=>setFailed(true)} onClick={()=>setZoom(v=>!v)}/>}
  </div>
  <div className="image-viewer-actions"><button type="button" className="outline" disabled={failed} onClick={()=>setZoom(v=>!v)}>{zoom?<ZoomOut size={16}/>:<ZoomIn size={16}/>}<span>{zoom?'适合屏幕':'查看细节'}</span></button><a className="outline" href={imageDownloadUrl(src)} download><Download size={16}/>保存图片</a><a className="outline" href={src} target="_blank" rel="noopener noreferrer"><ExternalLink size={16}/>打开原图</a></div>
 </Modal>,document.body);
}
/** Inline span keeps Markdown paragraphs valid. Large bytes stay outside SSE
 * and the DOM until a thumbnail/preview is actually requested. */
export function OutputImage({src,name='图片',thumbnail=false}:{src:string;name?:string;thumbnail?:boolean}){
 const [open,setOpen]=useState(false),[failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
 useEffect(()=>{setFailed(false);setAttempt(0);},[src]);
 // Native message_end may arrive just before the JSONL append. Retry only this
 // bounded, read-only image request; never retry a model/tool operation.
 useEffect(()=>{if(!failed||attempt>=2||!src.includes('/image?'))return;const timer=setTimeout(()=>{setAttempt(n=>n+1);setFailed(false);},attempt?1400:450);return()=>clearTimeout(timer);},[failed,attempt,src]);
 if(!src)return <span className="image-unavailable">图片地址不可用</span>;
 return <span className={thumbnail?'image-thumbnail-wrap':'output-image'}>
  <button type="button" className={thumbnail?'image-thumbnail':'output-image-button'} aria-label={'查看图片 '+name} onClick={()=>setOpen(true)}>
   {failed?<span className="image-fallback"><ImageIcon size={24}/><span>{name}<small>图片暂不可用 · 点击重试或打开原图</small></span></span>:<img key={src+attempt} src={src} alt={name} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>}
   {!thumbnail&&!failed&&<span className="image-expand-hint"><ZoomIn size={14}/>查看图片</span>}
  </button>{open&&<ImageViewer src={src} name={name} onClose={()=>setOpen(false)}/>}
 </span>;
}
export function ImageLink({src,name,children}:{src:string;name:string;children:React.ReactNode}){
 const [open,setOpen]=useState(false);
 return <><a href={src} target="_blank" rel="noopener noreferrer" onClick={e=>{if(e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){e.preventDefault();setOpen(true);}}}>{children}</a>{open&&<ImageViewer src={src} name={name} onClose={()=>setOpen(false)}/>}</>;
}
