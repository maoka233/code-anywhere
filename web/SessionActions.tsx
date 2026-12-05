import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Archive,ArrowUpRight,Check,Folder,LoaderCircle,MoreHorizontal,Pencil,RotateCcw,Trash2,X} from 'lucide-react';
import type {Session} from '../shared/types.js';
import type {DeletePreview,DeleteReceipt,SessionAction} from '../shared/session-actions.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
export function SessionMenu<T extends Pick<Session,'id'|'title'|'archived'>>({session,running=false,header=false,deletable=true,onAction}:{session:T;running?:boolean;header?:boolean;deletable?:boolean;onAction:(action:SessionAction,session:T)=>void}){
  const [open,setOpen]=useState(false),[position,setPosition]=useState({left:0,top:0});
  const trigger=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
  const label=header?'会话选项':'会话选项：'+session.title;
  function close(restore=false){setOpen(false);if(restore)requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));}
  useLayoutEffect(()=>{
    if(!open)return;
    let anchor:DOMRect|undefined;
    const place=()=>{const r=trigger.current?.getBoundingClientRect();if(!r)return;anchor=r;const w=224,h=menu.current?.offsetHeight||194;setPosition({left:Math.max(10,Math.min(r.right-w,innerWidth-w-10)),top:r.bottom+h+8<innerHeight?r.bottom+7:Math.max(10,r.top-h-7)});};
    place();const focus=requestAnimationFrame(()=>menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true}));
    const outside=(e:PointerEvent)=>{if(!menu.current?.contains(e.target as Node)&&!trigger.current?.contains(e.target as Node))close();};
    // A click may first scroll a lower list row into view. Its queued scroll
    // event must not dismiss the menu that has just opened at that position.
    const scroll=(e:Event)=>{if(menu.current?.contains(e.target as Node))return;const r=trigger.current?.getBoundingClientRect();if(!r||!anchor||Math.abs(r.top-anchor.top)>1||Math.abs(r.left-anchor.left)>1)close();};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}};
    document.addEventListener('keydown',escape,true);document.addEventListener('pointerdown',outside);window.addEventListener('resize',place);document.addEventListener('scroll',scroll,true);
    return()=>{cancelAnimationFrame(focus);document.removeEventListener('keydown',escape,true);document.removeEventListener('pointerdown',outside);window.removeEventListener('resize',place);document.removeEventListener('scroll',scroll,true);};
  },[open]);
  useEffect(()=>setOpen(false),[session.id]);
  function keyboard(e:React.KeyboardEvent){
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);return;}
    if(e.key==='Tab'){close();return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    e.preventDefault();const buttons=[...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')||[])],i=buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();
  }
  function choose(action:SessionAction){close();onAction(action,session);}
  return <><button ref={trigger} type="button" className={'session-menu-trigger '+(header?'header-menu-trigger':'')} aria-label={label} title="会话选项" aria-haspopup="menu" aria-expanded={open} onClick={()=>setOpen(v=>!v)}><MoreHorizontal size={19}/></button>
    {open&&createPortal(<div ref={menu} className="session-popover" role="menu" aria-label="会话操作" style={position} onKeyDown={keyboard}>
      <div className="popover-caption" title={session.title}>{session.title}</div>
      <button role="menuitem" onClick={()=>choose('rename')}><Pencil size={16}/><span>重命名</span></button>
      <button role="menuitem" disabled={running} title={running?'请先结束或停止任务':undefined} onClick={()=>choose(session.archived?'restore':'archive')}>{session.archived?<RotateCcw size={16}/>:<Archive size={16}/>}<span>{session.archived?'恢复会话':'归档会话'}</span></button>
      {deletable&&<><div className="popover-divider"/>
      <button role="menuitem" className="danger-item" disabled={running} title={running?'请先结束或停止任务':undefined} onClick={()=>choose('delete')}><Trash2 size={16}/><span>删除会话</span></button></>}
      {running&&<small className="popover-hint">任务结束后可归档或删除</small>}
    </div>,document.body)}
  </>;
}
type ManagedSession=Pick<Session,'id'|'title'|'archived'>&{revision?:number};
export interface SessionDialogSelection<T extends ManagedSession=Session> {kind:'rename'|'delete';session:T}
export function SessionActionDialog<T extends ManagedSession=Session>({selection,api,onClose,onUpdated,onDeleted,basePath='/sessions'}:{selection:SessionDialogSelection<T>;api:Api;onClose:()=>void;onUpdated:(s:T)=>void;onDeleted:(r:DeleteReceipt)=>void;basePath?:'/sessions'|'/claude-chat'}){
  const titleId=useId(),{session,kind}=selection,dialog=useRef<HTMLDialogElement>(null),operation=useRef(crypto.randomUUID());
  const [name,setName]=useState(session.title),[preview,setPreview]=useState<DeletePreview|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(kind==='delete'),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
  const body=useRef<any>(null),cancelButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{const previous=document.activeElement as HTMLElement;dialog.current?.showModal();if(kind==='delete')cancelButton.current?.focus();let cancelled=false;
    if(kind==='delete')api<DeletePreview>(basePath+'/'+session.id+'/delete-preview').then(p=>{if(!cancelled)setPreview(p);}).catch(e=>!cancelled&&setError(e.message)).finally(()=>!cancelled&&setLoading(false));
    return()=>{cancelled=true;dialog.current?.close();if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  async function refresh(){setLoading(true);setError('');try{setPreview(await api(basePath+'/'+session.id+'/delete-preview'));body.current=null;setUncertain(false);}catch(e:any){setError(e.message);}finally{setLoading(false);}}
  async function submit(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');
    try{
      if(kind==='rename'){const updated=await api<T>(basePath+'/'+session.id,{title:name.trim(),...(basePath==='/claude-chat'?{revision:session.revision}:{})},'PATCH');onUpdated(updated);return;}
      if(!preview?.canDelete)return;
      body.current??={operation_id:operation.current,confirmed:true,expected_revision:preview.revision};
      const result=await api<DeleteReceipt>(basePath+'/'+session.id,body.current,'DELETE');onDeleted(result);
    }catch(e:any){setError(e.message);if(kind==='delete'){setUncertain(![400,403,404,409].includes(e.status));if([400,403,404,409].includes(e.status))body.current=null;}}
    finally{setBusy(false);}
  }
  return <dialog ref={dialog} aria-labelledby={titleId} onKeyDown={e=>{if(e.key==='Escape')e.stopPropagation();}} className={'modal session-action-dialog '+(kind==='delete'?'delete-dialog':'')} onCancel={e=>{if(busy)e.preventDefault();else onClose();}}>
    <div className="modal-head"><h2 id={titleId}>{kind==='delete'?'删除这段会话？':'重命名会话'}</h2><button className="icon" aria-label="关闭会话操作" type="button" disabled={busy} onClick={onClose}><X size={18}/></button></div>
    <form onSubmit={submit}>{kind==='rename'?<label>会话名称<input aria-label="会话名称" autoFocus value={name} onChange={e=>setName(e.target.value)} maxLength={100} required disabled={busy}/></label>:<>
      <div className="delete-session-name"><div className="delete-symbol"><Trash2 size={21}/></div><div><strong>{session.title}</strong><span>{session.archived?'已归档会话':'最近的对话'}</span></div></div>
      <p className="delete-summary">删除这段会话、执行记录，以及它独有的本地会话文件和上传附件副本。删除后无法在应用内恢复。</p>
      {loading?<p className="deletion-loading"><LoaderCircle size={16} className="spin"/>正在核对会话与分支…</p>:preview&&<>
        <div className="deletion-counts"><span>{preview.runCount} 次执行</span><span>{preview.attachmentCount} 个附件记录</span>{preview.branchCount>0&&<span>{preview.branchCount} 个分支保留</span>}</div>
        <div className="delete-preserved"><Check size={16}/><p>项目文件不会删除，已经发生的改动不会撤销。其他分支及其引用的附件保持可用。</p></div>
        <div className="storage-boundary"><strong>同时清理本地文件</strong><p>将清理 {preview.cleanupFiles} {basePath==='/claude-chat'?'项原生历史或附件':'个独有文件'}（{preview.cleanupBytes>=1048576?(preview.cleanupBytes/1048576).toFixed(1)+' MB':Math.ceil(preview.cleanupBytes/1024)+' KB'}）。其他会话仍在使用的 {preview.sharedFiles} 个共享文件保留。</p>{preview.outsideManagedFiles>0&&<p>另有 {preview.outsideManagedFiles} 个文件不属于应用托管目录，不会改动。</p>}{basePath==='/claude-chat'&&<p>原生历史包含该会话的主记录和子代理记录；不会删除 Claude 的账号、设置、项目记忆或其他会话。</p>}<p>项目文件和你的原始上传源文件不会删除。清理遇到占用或权限错误时会显示待清理，并在空闲时重试。</p></div>
        {!preview.canDelete&&<p className="inline-error" role="alert">{preview.reason}</p>}
      </>}
    </>}
      {error&&<div className="inline-error" role="alert">{error}{kind==='delete'&&!uncertain&&<button className="text-button" type="button" onClick={()=>void refresh()}>重新核对</button>}</div>}
      {uncertain&&<p className="modal-description">请求结果尚未确认。重试使用同一操作编号，不会重复处理。</p>}
      <div className="modal-actions"><button ref={cancelButton} className="outline" type="button" disabled={busy} onClick={onClose}>取消</button><button className={kind==='delete'?'danger-button':'primary'} disabled={busy||loading||(kind==='rename'?!name.trim():!preview?.canDelete)}>{busy?<LoaderCircle size={16} className="spin"/>:kind==='delete'?<Trash2 size={16}/>:<Check size={16}/>}{busy?'正在处理':kind==='delete'?(uncertain?'重试确认删除':'确认删除'):'保存'}</button></div>
    </form>
  </dialog>;
}
