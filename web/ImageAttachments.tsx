import React from 'react';
import {isImageMime,imageMessageRun} from '../shared/image-input.js';
import type {Attachment,NativeMessage,Run} from '../shared/types.js';
import {textOf} from '../shared/projection.js';
import {OutputImage} from './OutputImage.js';
export function ImageThumbnail({id,name}:{id:string;name:string}){return <OutputImage src={'/api/uploads/'+encodeURIComponent(id)} name={name} thumbnail/>;}
export function NativeImages({message,sessionId}:{message:NativeMessage;sessionId:string}){
 const blocks=(Array.isArray(message.content)?message.content:[]).filter((b:any)=>b&&typeof b==='object');
 const images=blocks.flatMap((b:any,index:number)=>{
  if(b.type!=='image')return [];
  const q=new URLSearchParams({index:String(index)});
  if(message.entryId)q.set('entryId',message.entryId);
  else if(message.timestamp!==undefined){q.set('timestamp',String(message.timestamp));q.set('role',message.role);if(message.toolCallId)q.set('toolCallId',message.toolCallId);}
  else return [];
  return [{src:`/api/sessions/${encodeURIComponent(sessionId)}/image?${q}`,index}];
 });
 return images.length?<div className="message-image-previews native-image-previews">{images.map(({src,index})=><OutputImage key={index} src={src} name={'图片 '+(index+1)} thumbnail={message.role==='toolResult'}/>)}</div>:null;
}
export function MessageImages({message,runs,attachments,sessionId=''}:{message:NativeMessage;runs:Run[];attachments:Attachment[];sessionId?:string}){
 const run=message.role==='user'?imageMessageRun(textOf(message.content),message.timestamp,runs):null;
 const images=run?attachments.filter(f=>run.attachments.includes(f.id)&&isImageMime(f.mime)):[];
 return images.length?<div className="message-image-previews">{images.map(f=><ImageThumbnail key={f.id} id={f.id} name={f.name}/>)}</div>:sessionId?<NativeImages message={message} sessionId={sessionId}/>:null;
}
