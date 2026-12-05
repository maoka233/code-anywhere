import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import type {NativeAgyTrajectory,NativeAgyRevertPreview,NativeAgyRevertFile} from './agy-native-history.js';
import {undoFilePath,undoFileState} from './agy-native-undo-files.js';
/** Check persisted native edit evidence when native preview is empty. A journal
 * difference is evidence of a missing native undo snapshot, NOT permission for
 * the app to pretend native will undo it. This code never writes project files. */
export function nativeJournalRevertPreview(source:NativeAgyTrajectory,inclusiveStep:number,roots:string[]):NativeAgyRevertPreview{
 const files=new Map<string,{path:string;current:string;value:string;exists:boolean;desiredExists:boolean}>();let total=0;
 for(const step of source.steps.slice(inclusiveStep+1).reverse()){
  const action=step.codeAction;if(!action)continue;const result=action.actionResult;
  if(!result||!Object.keys(result).length)continue;
  const edit=result.edit;if(!edit){if(result.error||result.failure)continue;throw Error('原生文件预览缓存缺失，且这一类文件操作的记录尚未适配');}
  const diff=edit.diff,uri=edit.absoluteUri;if(typeof uri!=='string'||!Array.isArray(diff?.unifiedDiff?.lines))throw Error('原生文件更改记录不完整，未猜测撤销范围');
  const path=undoFilePath(uri,roots);let state=files.get(path);
  if(!state){const current=undoFileState(path);if(!current.exists)throw Error('原生已修改文件目前不存在，无法核对撤销预览');const bytes=readFileSync(path);if(bytes.includes(0)||!Buffer.from(bytes.toString('utf8')).equals(bytes))throw Error('原生更改记录仅支持可核对的 UTF-8 文件');total+=bytes.length;if(total>32*1024*1024||files.size>=200)throw Error('原生文件预览超过安全范围');state={path,current:bytes.toString('utf8'),value:bytes.toString('utf8'),exists:true,desiredExists:true};files.set(path,state);}
  if(!state.desiredExists)throw Error('原生文件更改顺序不一致');const old:string[]=[],next:string[]=[];
  for(const l of diff.unifiedDiff.lines){const text=l.text||'';if(typeof text!=='string')throw Error('原生文件差异格式无效');switch(l.type){case 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED':old.push(text);next.push(text);break;case 'UNIFIED_DIFF_LINE_TYPE_DELETE':old.push(text);break;case 'UNIFIED_DIFF_LINE_TYPE_INSERT':next.push(text);break;default:throw Error('原生文件差异类型尚未适配');}}
  const start=Number(diff.startLine??0),end=Number(diff.endLine??start);if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start)throw Error('原生文件行边界无效');
  const current=state.value.split('\n');if(current.slice(start,start+next.length).join('\n')!==next.join('\n')||start+next.length>current.length)throw Error('文件在原生修改后又发生变化，无法核对撤销预览；可先仅回退对话');
  // A native createFile overwrite records its full new content. It provides an
  // additional independent range check without inferring an arbitrary patch.
  const created=action.actionSpec?.createFile;
  if(created&&typeof created.instruction==='string'&&start===0&&state.value===created.instruction){state.value=old.join('\n');if(!created.overwrite&&old.length===0)state.desiredExists=false;}
  else{if(old.length&&old.length!==end-start+1)throw Error('原生文件差异不是完整精确行范围，未执行撤销');current.splice(start,next.length,...old);state.value=current.join('\n');}
 }
 const codeEditPreviews:NativeAgyRevertFile[]=[];
 for(const f of files.values()){if(f.desiredExists&&f.value===f.current)continue;codeEditPreviews.push({fileUri:pathToFileURL(f.path).href,actionType:f.desiredExists?'CODE_REVERT_ACTION_TYPE_MODIFY':'CODE_REVERT_ACTION_TYPE_DELETE',diff:{lines:[...f.current.split('\n').map(text=>({type:'UNIFIED_DIFF_LINE_TYPE_DELETE',text})),...(f.desiredExists?f.value.split('\n').map(text=>({type:'UNIFIED_DIFF_LINE_TYPE_INSERT',text})):[])]}});}
 return {codeEditPreviews};
}
