import type {Run} from './types.js';
/** Equal image-only prompts across turns must not display the latest turn's file. */
export function imageMessageRun(text:string,timestamp:number|undefined,runs:Run[]):Run|undefined {
 const matches=runs.filter(r=>r.attachments.length>0&&(text===r.message||text.startsWith(r.message+'\n\n用户附加的本地文件')));
 const exact=timestamp===undefined?matches:matches.filter(r=>timestamp>=r.created_at&&timestamp<=(r.ended_at??Number.POSITIVE_INFINITY));
 return exact.length===1?exact[0]:undefined;
}
export const supportedImageMimes=['image/png','image/jpeg','image/webp','image/gif'] as const;
export function isImageMime(mime:string|undefined):boolean {return supportedImageMimes.includes(mime as any);}
export function supportsImageInput(model:{input?:string[]}|undefined):boolean {return !!model?.input?.includes('image');}
export function inputMessage(message:string,hasAttachments:boolean):string {return message.trim()||(hasAttachments?'请查看附加的文件或图片。':'');}
