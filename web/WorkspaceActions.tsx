import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Check,Folder,LoaderCircle,MoreHorizontal,Pencil,Trash2,X} from 'lucide-react';
import type {Workspace} from '../shared/types.js';
import type {WorkspaceSelection,WorkspaceDeletePreview,WorkspaceDeleteReceipt} from '../shared/workspace-actions.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
type FolderRef=WorkspaceSelection['workspace'];
export function WorkspaceMenu({workspace,onAction}:{workspace:FolderRef;onAction:(value:WorkspaceSelection)=>void}){
 const [open,setOpen]=useState(false),[position,setPosition]=useState({left:0,top:0});const trigger=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
 const close=(focus=false)=>{setOpen(false);if(focus)requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));};
 useLayoutEffect(()=>{if(!open)return;let anchor:DOMRect|undefined;
  const place=()=>{const r=trigger.current?.getBoundingClientRect();if(!r)return;anchor=r;const width=224,height=menu.current?.offsetHeight||134;setPosition({left:Math.max(10,Math.min(r.right-width,innerWidth-width-10)),top:r.bottom+height+8<innerHeight?r.bottom+7:Math.max(10,r.top-height-7)});};place();
  menu.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
  const outside=(e:PointerEvent)=>{if(!menu.current?.contains(e.target as Node)&&!trigger.current?.contains(e.target as Node))close();};
  const scroll=(e:Event)=>{if(menu.current?.contains(e.target as Node))return;const r=trigger.current?.getBoundingClientRect();if(!r||!anchor||Math.abs(r.top-anchor.top)>1)close();};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape,true);document.addEventListener('scroll',scroll,true);window.addEventListener('resize',place);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true);document.removeEventListener('scroll',scroll,true);window.removeEventListener('resize',place);};
 },[open]);
 const choose=(kind:WorkspaceSelection['kind'])=>{close();onAction({kind,workspace});};
 return <><button ref={trigger} type="button" className="workspace-menu-trigger" aria-label={'工作区选项：'+workspace.name} title="工作区选项" aria-haspopup="menu" aria-expanded={open} onClick={()=>setOpen(v=>!v)}><MoreHorizontal size={17}/></button>
 {open&&createPortal(<div ref={menu} className="session-popover workspace-popover" role="menu" aria-label="工作区操作" style={position} onKeyDown={e=>{if(e.key==='Tab'){close();return;}if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();const buttons=[...menu.current!.querySelectorAll<HTMLButtonElement>('button')],current=buttons.indexOf(document.activeElement as HTMLButtonElement),next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(current+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();}}}><div className="popover-caption">{workspace.name}</div><button role="menuitem" onClick={()=>choose('rename')}><Pencil size={16}/><span>重命名工作区</span></button><div className="popover-divider"/><button role="menuitem" className="danger-item" onClick={()=>choose('delete')}><Trash2 size={16}/><span>删除工作区</span></button></div>,document.body)}</>;
}
export function WorkspaceActionDialog({selection,api,onClose,onRenamed,onDeleted}:{selection:WorkspaceSelection;api:Api;onClose:()=>void;onRenamed:(w:Workspace)=>void;onDeleted:(r:WorkspaceDeleteReceipt)=>void}){
 const {workspace,kind}=selection,id=useId(),dialog=useRef<HTMLDialogElement>(null),cancel=useRef<HTMLButtonElement>(null),operation=useRef(crypto.randomUUID()),body=useRef<any>(null);
 const [name,setName]=useState(workspace.name),[preview,setPreview]=useState<WorkspaceDeletePreview|null>(null),[loading,setLoading]=useState(kind==='delete'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[cascade,setCascade]=useState(false),[uncertain,setUncertain]=useState(false);
 useEffect(()=>{const prior=document.activeElement as HTMLElement;dialog.current?.showModal();if(kind==='delete')cancel.current?.focus();let disposed=false;
  if(kind==='delete')api<WorkspaceDeletePreview>('/workspaces/'+workspace.id+'/delete-preview').then(p=>{if(!disposed)setPreview(p);}).catch(e=>{if(!disposed)setError(e.message);}).finally(()=>{if(!disposed)setLoading(false);});
  return()=>{disposed=true;dialog.current?.close();if(prior?.isConnected)prior.focus({preventScroll:true});};
 },[]);
 async function refresh(){setLoading(true);setError('');try{setPreview(await api('/workspaces/'+workspace.id+'/delete-preview'));setCascade(false);body.current=null;setUncertain(false);}catch(e:any){setError(e.message);}finally{setLoading(false);}}
 async function submit(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');try{
  if(kind==='rename'){onRenamed(await api<Workspace>('/workspaces/'+workspace.id,{name:name.trim(),expected_name:workspace.name},'PATCH'));return;}
  if(!preview?.canDelete||preview.totalSessions>0&&!cascade)return;
  body.current??={operation_id:operation.current,confirmed:true,expected_revision:preview.revision,delete_sessions:cascade};
  onDeleted(await api<WorkspaceDeleteReceipt>('/workspaces/'+workspace.id,body.current,'DELETE'));
 }catch(e:any){setError(e.message);if(kind==='delete'){setUncertain(![400,401,403,404,409,410].includes(e.status));if([400,401,403,404,409,410].includes(e.status))body.current=null;}}finally{setBusy(false);}}
 const disabled=busy||loading||(kind==='rename'?!name.trim():!preview?.canDelete||preview.totalSessions>0&&!cascade);
 return <dialog ref={dialog} className="modal session-action-dialog workspace-action-dialog" aria-labelledby={id} onCancel={e=>{if(busy)e.preventDefault();else onClose();}} onKeyDown={e=>{if(e.key==='Escape')e.stopPropagation();}}>
 <div className="modal-head"><h2 id={id}>{kind==='rename'?'重命名工作区':'删除这个工作区？'}</h2><button type="button" className="icon" aria-label="关闭工作区操作" disabled={busy} onClick={onClose}><X size={18}/></button></div>
 <form onSubmit={submit}>
 {kind==='rename'?<><label>工作区名称<input aria-label="工作区名称" value={name} onChange={e=>setName(e.target.value)} maxLength={80} required autoFocus disabled={busy}/></label><p className="modal-description">Pi、Claude 和 Antigravity 会同步显示新名称。目录路径、会话和正在执行的任务保持不变。</p></>:<>
 <div className="delete-session-name"><Folder size={23}/><strong>{workspace.name}</strong></div>
 <p className="workspace-path">{workspace.path}</p>
 <div className="delete-preserved"><Check size={17}/><p><strong>不会删除 Mac 上的项目文件夹或代码。</strong> 这里只移除工作区管理记录及你明确确认删除的会话历史，已执行的项目改动不会回滚。</p></div>
 {loading?<p className="deletion-loading"><LoaderCircle size={16} className="spin"/>正在核对所有引擎的会话与运行任务…</p>:preview&&<>
 <div className="workspace-engine-counts"><p><strong>Pi：{preview.pi.total} 个会话</strong><span>其中 {preview.pi.archived} 个已归档</span></p><p><strong>Claude：{preview.claude.total} 个会话</strong><span>其中 {preview.claude.archived} 个已归档</span></p>{preview.agy&&<p><strong>Antigravity：{preview.agy.total} 个会话</strong><span>其中 {preview.agy.archived} 个已归档</span></p>}</div>
 {preview.totalSessions>0?<label className="workspace-cascade-confirm"><input type="checkbox" aria-label="同时删除该工作区的 Pi 和 Claude 会话历史" checked={cascade} onChange={e=>setCascade(e.target.checked)} disabled={busy||uncertain}/><span>同时删除该工作区内的全部 Pi、Claude 和 Antigravity 应用会话、归档与执行记录。Pi、Claude 的独有历史和附件按现有规则清理；Antigravity 原生历史保留。删除后无法在应用内恢复。</span></label>:<p className="modal-description">这是空工作区，确认后仅从客户端移除。</p>}
 <p className="modal-description">{preview.runCount} 次历史执行，{preview.attachmentCount} 个附件记录。预计清理 {preview.cleanupFiles} 项独有文件／原生历史；共享或非托管文件保留。文件清理失败会保留待清理状态，不会假装成功。</p>
 {!preview.canDelete&&<p className="inline-error" role="alert">{preview.reason}</p>}
 </>}
 </>}
 {error&&<div className="inline-error" role="alert">{error}{kind==='delete'&&!uncertain&&<button type="button" className="text-button" onClick={()=>void refresh()} disabled={busy}>重新核对</button>}</div>}
 {uncertain&&<p className="modal-description">结果尚未确认。重试沿用同一操作编号，不会重复处理。</p>}
 <div className="modal-actions"><button ref={cancel} type="button" className="outline" onClick={onClose} disabled={busy}>取消</button><button className={kind==='delete'?'danger-button':'primary'} disabled={disabled}>{busy?<LoaderCircle size={16} className="spin"/>:kind==='delete'?<Trash2 size={16}/>:<Check size={16}/>}{busy?'正在处理':kind==='rename'?'保存':uncertain?'重试确认删除':'确认删除工作区'}</button></div>
 </form></dialog>;
}
