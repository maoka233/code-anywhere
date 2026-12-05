import type { NativeMessage } from './types.js';

export type TextPhase = 'commentary' | 'final_answer';
export interface MessageContent { text:string; thinking:string; commentary:string }

/** Pi Responses stores the message phase in a versioned text signature.
 * Classify by protocol metadata, never by words in the answer. Unknown/legacy
 * signatures stay ordinary text; commentary is NOT private model reasoning. */
export function textPhase(block:any):TextPhase|undefined {
  if(block?.type!=='text')return undefined;
  if(block.phase==='commentary'||block.phase==='final_answer')return block.phase;
  if(typeof block.textSignature!=='string'||!block.textSignature.startsWith('{'))return undefined;
  try {
    const signature=JSON.parse(block.textSignature);
    if(signature?.v===1&&typeof signature.id==='string'&&(signature.phase==='commentary'||signature.phase==='final_answer'))return signature.phase;
  }catch{/* Opaque/legacy signatures are not display instructions. */}
  return undefined;
}

/** Read-only display projection. Never use this to construct model history. */
export function messageContent(message:Pick<NativeMessage,'role'|'content'>):MessageContent {
  if(typeof message.content==='string')return {text:message.content,thinking:'',commentary:''};
  const text:string[]=[],thinking:string[]=[],commentary:string[]=[];
  for(const block of Array.isArray(message.content)?message.content:[]){
    if(block?.type==='text'&&typeof block.text==='string'){
      (message.role==='assistant'&&textPhase(block)==='commentary'?commentary:text).push(block.text);
    }else if(message.role==='assistant'&&block?.type==='thinking'&&typeof block.thinking==='string')thinking.push(block.thinking);
  }
  return {text:text.join('\n'),thinking:thinking.join('\n'),commentary:commentary.join('\n')};
}
