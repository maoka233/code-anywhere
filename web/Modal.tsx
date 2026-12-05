import React,{createContext,useCallback,useContext,useEffect,useId,useRef,useState} from 'react';
import {X} from 'lucide-react';
import './modal-behavior.css';
const DraftContext=createContext<(id:string,state:{dirty:boolean;busy:boolean}|null)=>void>(()=>{});
/** Register only in-memory form state. API keys are never persisted in browser storage. */
export function useDialogDraft(dirty:boolean,busy=false){
 const id=useId(),report=useContext(DraftContext);
 useEffect(()=>{report(id,{dirty,busy});},[id,dirty,busy,report]);
 useEffect(()=>()=>report(id,null),[id,report]);
}
export function Modal({title,children,onClose,wide=false,dirty=false,busy=false,className=''}:{title:string;children:React.ReactNode;onClose:()=>void;wide?:boolean;dirty?:boolean;busy?:boolean;className?:string}){
 const titleId=useId(),ref=useRef<HTMLDialogElement>(null),forms=useRef(new Map<string,{dirty:boolean;busy:boolean}>());
 const [,render]=useState(0),[confirm,setConfirm]=useState(false);
 const report=useCallback((id:string,state:{dirty:boolean;busy:boolean}|null)=>{const old=forms.current.get(id);if(state){if(old?.dirty===state.dirty&&old?.busy===state.busy)return;forms.current.set(id,state);}else if(!forms.current.delete(id))return;render(n=>n+1);},[]);
 const modified=dirty||[...forms.current.values()].some(s=>s.dirty),working=busy||[...forms.current.values()].some(s=>s.busy);
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null;ref.current?.showModal();return()=>{ref.current?.close();if(previous?.isConnected)previous.focus({preventScroll:true});};},[]);
 useEffect(()=>{if(!modified)setConfirm(false);},[modified]);
 useEffect(()=>{if(!modified)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[modified]);
 function close(){if(working)return;if(modified){setConfirm(true);return;}onClose();}
 return <dialog ref={ref} aria-labelledby={titleId} className={'modal managed-modal'+(wide?' wide':'')+' '+className} onCancel={e=>{e.preventDefault();close();}} onKeyDown={e=>{if(e.key==='Escape')e.stopPropagation();}}>
  <div className="modal-head"><h2 id={titleId}>{title}</h2><button type="button" className="icon" aria-label="关闭" disabled={working} onClick={close}><X/></button></div>
  {confirm&&<section className="unsaved-dialog-notice" role="alert"><div><strong>还有未保存的修改</strong><p>关闭后会丢弃这些修改，已保存的配置不受影响。</p></div><div className="unsaved-dialog-actions"><button type="button" className="outline" onClick={()=>setConfirm(false)}>继续编辑</button><button type="button" className="text-button" disabled={working} onClick={onClose}>放弃修改并关闭</button></div></section>}
  <DraftContext.Provider value={report}>{children}</DraftContext.Provider>
 </dialog>;
}
