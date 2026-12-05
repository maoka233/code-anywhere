import {lstatSync,realpathSync,readFileSync,existsSync} from 'node:fs';
import {dirname,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import type {NativeAgyRevertPreview} from './agy-native-history.js';
import type {AgyNativeUndoFile} from '../shared/agy-history.js';
export const undoHash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
export interface UndoFileState {path:string;exists:boolean;hash:string;mode:number;bytes:number;}
export interface UndoPlannedFile {view:AgyNativeUndoFile;before:UndoFileState;after:{exists:boolean;hash:string};}
const within=(p:string,root:string)=>p===root||p.startsWith(root+sep);
/** Resolve native-provided file URIs only inside this session's real roots.
 * Symlink files and metadata/credential locations are never undo targets. */
export function undoFilePath(value:string,roots:string[]):string {
 let requested:string;
 if(value.startsWith('file:')){const u=new URL(value);if(u.host||u.search||u.hash)throw Error('文件撤销预览包含非本地地址');requested=fileURLToPath(u);}else requested=value;
 if(!requested.startsWith('/')||requested.includes('\0'))throw Error('文件撤销预览路径无效');
 requested=resolve(requested);let parent=dirname(requested);while(!existsSync(parent)){const next=dirname(parent);if(next===parent)throw Error('文件父目录不可核对');parent=next;}
 const actual=resolve(realpathSync(parent),relative(parent,requested)),allowed=roots.map(p=>realpathSync(p));
 if(!allowed.some(root=>within(actual,root))||actual.split(sep).includes('.git'))throw Error('文件撤销涉及工作区之外或 Git 内部数据，未执行');
 if(existsSync(actual)&&lstatSync(actual).isSymbolicLink())throw Error('文件撤销目标是符号链接，未执行');return actual;
}
export function undoFileState(path:string):UndoFileState {
 let st;try{st=lstatSync(path);}catch(e:any){if(e.code==='ENOENT')return {path,exists:false,hash:'missing',mode:0,bytes:0};throw e;}
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>8*1024*1024)throw Error('文件撤销仅接受不超过8MB的独立普通文件');
 const data=readFileSync(path);if(data.length!==st.size)throw Error('文件正在变化，请重新预览');return {path,exists:true,hash:undoHash(data),mode:st.mode&0o777,bytes:data.length};
}
export function sameUndoFile(a:UndoFileState,b:UndoFileState){return a.path===b.path&&a.exists===b.exists&&a.hash===b.hash&&a.mode===b.mode;}
/** Native diff contains complete old/new lines, not an invented reverse patch.
 * The preview is refused if its old side does not equal the current file. */
export function planUndoFiles(raw:NativeAgyRevertPreview,roots:string[]):UndoPlannedFile[] {
 const seen=new Set<string>();let bytes=0;
 return raw.codeEditPreviews.map(f=>{
  const path=undoFilePath(f.fileUri,roots);if(seen.has(path))throw Error('原生撤销预览含重复文件');seen.add(path);
  const actions:Record<string,AgyNativeUndoFile['action']>={'CODE_REVERT_ACTION_TYPE_MODIFY':'modify','CODE_REVERT_ACTION_TYPE_CREATE':'create','CODE_REVERT_ACTION_TYPE_DELETE':'delete'};const action=actions[f.actionType];
  if(!action)throw Error('原生文件撤销类型尚未适配');
  const before=undoFileState(path),data=before.exists?readFileSync(path):Buffer.alloc(0);if(data.includes(0)||!Buffer.from(data.toString('utf8')).equals(data))throw Error('原生文件撤销预览不是可核对的 UTF-8 文本');
  const old:string[]=[],next:string[]=[],display:string[]=[];
  for(const l of f.diff.lines){const text=l.text||'';switch(l.type){case 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED':old.push(text);next.push(text);display.push(' '+text);break;case 'UNIFIED_DIFF_LINE_TYPE_DELETE':old.push(text);display.push('-'+text);break;case 'UNIFIED_DIFF_LINE_TYPE_INSERT':next.push(text);display.push('+'+text);break;default:throw Error('原生差异行格式尚未适配');}}
  const oldText=old.join('\n'),newText=next.join('\n');bytes+=data.length+Buffer.byteLength(newText);if(bytes>32*1024*1024)throw Error('本次文件撤销超过32MB，请缩小范围');
  if(action==='create'&&before.exists||action!=='create'&&!before.exists||oldText!==data.toString('utf8'))throw Error('原生文件预览与磁盘内容不一致，请重新核对');
  return {view:{path,action,diff:display.join('\n'),bytes:data.length},before,after:{exists:action!=='delete',hash:action==='delete'?'missing':undoHash(newText)}};
 });
}
export function verifyUndoFiles(files:UndoPlannedFile[],side:'before'|'after'){
 for(const f of files){const state=undoFileState(f.before.path);if(side==='before'?!sameUndoFile(state,f.before):state.exists!==f.after.exists||state.hash!==f.after.hash)return false;}return true;
}
