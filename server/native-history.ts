import {readFileSync} from 'node:fs';
import {safeMessage,textOf} from '../shared/projection.js';
export interface HistoryEntry {id:string;parentId:string|null;type:string;message?:any;timestamp?:string}
/** Read-only UI projection. Only native Pi creates, forks or appends model history. */
export function nativeEntries(path:string):HistoryEntry[]{
 let raw:string;try{raw=readFileSync(path,'utf8');}catch(e:any){if(e.code==='ENOENT')return [];throw e;}
 const lines=raw.split('\n'),entries:HistoryEntry[]=[];
 for(let i=0;i<lines.length;i++){if(!lines[i].trim())continue;try{const e=JSON.parse(lines[i]);if(e.id&&Object.hasOwn(e,'parentId'))entries.push(e);}catch{if(i===lines.length-1)break;throw Error('Native Pi session contains a corrupt complete JSONL record');}}
 return entries;
}
export function activeBranch(entries:HistoryEntry[],leafId?:string|null):HistoryEntry[]{
 const nodes=new Map(entries.map(e=>[e.id,e]));let current=leafId===undefined?entries.at(-1):leafId?nodes.get(leafId):undefined;
 const chain:HistoryEntry[]=[],seen=new Set<string>();while(current){if(seen.has(current.id))throw Error('Native session has a cyclic parent chain');seen.add(current.id);chain.push(current);current=current.parentId?nodes.get(current.parentId):undefined;}return chain.reverse();
}
export function historyMessages(entries:HistoryEntry[],leafId?:string|null){return activeBranch(entries,leafId).filter(e=>e.type==='message'&&e.message).map(e=>({...safeMessage(e.message),entryId:e.id}));}
export function revisionTarget(entries:HistoryEntry[],targetId:string,kind:'edit'|'regenerate',leafId?:string|null){
 const branch=activeBranch(entries,leafId),index=branch.findIndex(e=>e.id===targetId);if(index<0)throw Error('所选消息不在当前会话分支中，请刷新');
 const target=branch[index];if(target.type!=='message'||!target.message)throw Error('请选择一条请求或回复');
 if(kind==='edit'&&target.message.role!=='user')throw Error('只能编辑用户请求');
 if(kind==='regenerate'&&target.message.role!=='assistant')throw Error('只能重新生成助手回复');
 const source=kind==='edit'?target:branch.slice(0,index).reverse().find(e=>e.type==='message'&&e.message?.role==='user');
 if(!source?.message)throw Error('找不到此回复对应的原始请求');
 return {source,target,text:textOf(source.message.content),leafId:leafId===undefined?entries.at(-1)?.id||null:leafId};
}
