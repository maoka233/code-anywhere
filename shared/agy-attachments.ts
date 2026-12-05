/** App attachment metadata; never base64, credentials or a user-supplied server path. */
export interface AgyAttachment {id:string;name:string;mime:string;size:number;sha256?:string;}
export const AGY_MAX_ATTACHMENTS=5;
export const AGY_MAX_ATTACHMENT_BYTES=8*1024*1024;
export const AGY_IMAGE_MIMES=['image/png','image/jpeg','image/webp','image/gif'] as const;
export const agyImageMime=(mime:string)=>AGY_IMAGE_MIMES.some(v=>v===mime);
export const agyAttachmentUrl=(session:string,id:string)=>`/api/agy-chat/${encodeURIComponent(session)}/uploads/${encodeURIComponent(id)}`;
export function validateAgyAttachmentBatch(files:readonly Pick<AgyAttachment,'size'>[]):void {
 if(files.length>AGY_MAX_ATTACHMENTS||files.some(f=>!Number.isSafeInteger(f.size)||f.size<=0)||files.reduce((n,f)=>n+f.size,0)>AGY_MAX_ATTACHMENT_BYTES)throw Error('每条消息最多 5 个附件，合计不超过 8 MB；不能上传空文件');
}
export const AGY_ATTACHMENT_CONTRACT='isolated-native-attachments-v1';

export function messageAgyAttachments(message:{blocks:readonly {type:string;id?:string;name?:string;mime?:string;size?:number}[]}):AgyAttachment[]{
 return message.blocks.filter(b=>(b.type==='image'||b.type==='file')&&typeof b.id==='string'&&typeof b.name==='string'&&typeof b.mime==='string'&&Number.isSafeInteger(b.size)).map(b=>({id:b.id!,name:b.name!,mime:b.mime!,size:b.size!}));
}
