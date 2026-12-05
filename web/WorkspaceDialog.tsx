import React,{useState} from 'react';
import {ArrowLeft,ChevronRight,FolderOpen,Plus,LoaderCircle,Search} from 'lucide-react';
import type {Workspace} from '../shared/types.js';
import {Modal} from './Modal.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
interface Props {workspaces:Workspace[];currentId?:string;initialAdd?:boolean;api:Api;onChoose:(id:string)=>void;onAdded:()=>void;onClose:()=>void}
export function WorkspaceDialog({workspaces,currentId,initialAdd=false,api,onChoose,onAdded,onClose}:Props){
 const [add,setAdd]=useState(initialAdd),[name,setName]=useState(''),[path,setPath]=useState(''),[query,setQuery]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const filtered=workspaces.filter(w=>(w.name+' '+w.path).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
 async function save(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');try{await api('/workspaces',{name,path});onAdded();setAdd(false);setName('');setPath('');if(initialAdd)onClose();}catch(e:any){setError(e.message);}finally{setBusy(false);}}
 function cancelAdd(){setAdd(false);setName('');setPath('');setError('');}
 return <Modal title={initialAdd?'添加工作区':'在哪个工作区新建对话？'} onClose={onClose} dirty={add&&!!(name.trim()||path.trim())} busy={busy} className="workspace-dialog app-sheet">
  <div className="workspace-body">
   <p className="modal-description">{initialAdd?'添加后会直接出现在侧边栏，不会自动执行任务。':'选择新对话的执行目录。已有会话始终按工作区显示在侧边栏，不会因此被隐藏。'}</p>
   {add?<form className="workspace-form" onSubmit={save}>
    {!initialAdd&&<button type="button" className="text-button" disabled={busy} onClick={cancelAdd}><ArrowLeft size={16}/>返回工作区列表</button>}
    <h3>添加工作区</h3>
    <label>工作区名称<input aria-label="工作区名称" value={name} onChange={e=>setName(e.target.value)} placeholder="例如：我的项目" required autoFocus disabled={busy}/></label>
    <label>Mac 上的完整路径<input aria-label="Mac 上的完整路径" aria-describedby="workspace-path-help" value={path} onChange={e=>setPath(e.target.value)} placeholder="/Users/你的用户名/githubproject/项目" required disabled={busy} autoCapitalize="off" autoCorrect="off" spellCheck={false}/></label>
    <p id="workspace-path-help" className="modal-description">已有目录直接使用；不存在时会在 Mac 上自动创建，包括缺少的父目录。不会覆盖已有文件。</p>
    {error&&<p className="inline-error workspace-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" className="outline" disabled={busy} onClick={initialAdd?onClose:cancelAdd}>取消</button><button className="primary" disabled={busy}>{busy?<LoaderCircle className="spin" size={16}/>:<Plus size={16}/>}{busy?'正在添加':'添加工作区'}</button></div>
   </form>:<>
    {workspaces.length>5&&<label className="workspace-search"><Search size={17}/><input type="search" aria-label="搜索工作区" placeholder="搜索名称或路径" value={query} onChange={e=>setQuery(e.target.value)}/></label>}
    <div className="workspace-list">{filtered.map(w=><button type="button" key={w.id} aria-current={w.id===currentId?'true':undefined} onClick={()=>onChoose(w.id)}><FolderOpen size={20}/><span><strong>{w.name}{w.id===currentId&&<em>当前</em>}</strong><small>{w.path}</small></span><ChevronRight size={16}/></button>)}</div>
    {!filtered.length&&<p className="settings-empty">没有找到匹配的工作区</p>}
    <button type="button" className="outline full workspace-add" onClick={()=>setAdd(true)}><Plus size={17}/>添加工作区</button>
   </>}
  </div>
 </Modal>;
}
