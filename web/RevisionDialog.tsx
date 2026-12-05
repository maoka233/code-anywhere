import React,{useEffect,useId,useRef,useState} from 'react';
import {X,LoaderCircle,RotateCw,Pencil} from 'lucide-react';
import './history-controls.css';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
export interface RevisionSelection {sessionId:string;entryId:string;kind:'edit'|'regenerate'}
export function RevisionDialog({selection,api,onClose,onCreated}:{selection:RevisionSelection;api:Api;onClose:()=>void;onCreated:(id:string)=>void}){
 const titleId=useId(),dialog=useRef<HTMLDialogElement>(null),operation=useRef(crypto.randomUUID()),submitted=useRef<any>(null);
 const [preview,setPreview]=useState<any>(null),[text,setText]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const [execution,setExecution]=useState<'answer'|'task'>(selection.kind==='regenerate'?'answer':'task'),[destination,setDestination]=useState<'current'|'new'>('current');
 const storage='pa.revision.'+selection.sessionId;
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();let cancelled=false;
  const pending=localStorage.getItem(storage);if(pending){try{const p=JSON.parse(pending);if(p.entry_id===selection.entryId&&p.kind===selection.kind){submitted.current=p;operation.current=p.operation_id;setUncertain(true);setText(p.message||'');setExecution(p.execution||'task');setDestination(p.destination||'new');}}catch{}}
  api(`/sessions/${selection.sessionId}/revision-preview?entry_id=${encodeURIComponent(selection.entryId)}&kind=${selection.kind}`).then(p=>{if(cancelled)return;setPreview(p);if(!submitted.current||selection.kind==='regenerate')setText(p.text);}).catch(e=>!cancelled&&setError(e.message));
  return()=>{cancelled=true;dialog.current?.close();if(previous?.isConnected)previous.focus({preventScroll:true});};
 },[]);
 async function send(e:React.FormEvent){e.preventDefault();if(busy||!preview)return;setBusy(true);setError('');
  const body=submitted.current||{operation_id:operation.current,entry_id:selection.entryId,kind:selection.kind,expected_leaf:preview.leaf_id,execution,destination,...(selection.kind==='edit'?{message:text}:{})};
  submitted.current=body;localStorage.setItem(storage,JSON.stringify(body));
  try{const r=await api(`/sessions/${selection.sessionId}/revisions`,body);if(!r.session?.id)throw Error('修改结果尚未确认');localStorage.removeItem(storage);onCreated(r.session.id);}
  catch(e:any){setError(e.message);if([400,403,404,409].includes(e.status)){submitted.current=null;localStorage.removeItem(storage);setUncertain(false);}else setUncertain(true);}
  finally{setBusy(false);}
 }
 const edit=selection.kind==='edit';
 return <dialog ref={dialog} aria-labelledby={titleId} className="modal revision-modal" onKeyDown={e=>{if(e.key==='Escape')e.stopPropagation();}} onCancel={e=>{if(busy)e.preventDefault();else onClose();}}>
  <div className="modal-head"><h2 id={titleId}>{edit?'编辑这条请求':'重新回答'}</h2><button className="icon" aria-label="关闭编辑窗口" disabled={busy} onClick={onClose}><X/></button></div>
  <p className="revision-explainer">{destination==='current'?'留在当前会话。旧内容保留为历史版本，可在消息旁切换。':'另开独立对话，当前会话不变。'}</p>
  <form onSubmit={send}>{!preview&&!error?<p><LoaderCircle className="spin" size={16}/>正在读取原始请求…</p>:<>
   {edit?<label>修改这条请求<textarea autoFocus aria-label="修改后的请求" value={text} onChange={e=>setText(e.target.value)} readOnly={uncertain||busy} rows={6}/></label>:<>
    <p className="revision-request-preview">{text}</p>
    <fieldset className="revision-execution" disabled={busy||uncertain}><legend>这次怎么处理</legend>
     <label><input type="radio" name="revision-execution" value="answer" checked={execution==='answer'} onChange={()=>setExecution('answer')}/><span>仅重新回答<small>使用已有执行结果，不调用工具、不重做任务</small></span></label>
     <label><input type="radio" name="revision-execution" value="task" checked={execution==='task'} onChange={()=>setExecution('task')}/><span>重新执行任务<small>从原请求重新开始，可能再次修改文件或调用服务</small></span></label>
    </fieldset>
   </>}
   {preview?.attachments>0&&<p className="subtle">原请求的 {preview.attachments} 个附件会保留。</p>}
   <details className="revision-options"><summary>更多选项</summary><label><input type="checkbox" checked={destination==='new'} onChange={e=>setDestination(e.target.checked?'new':'current')} disabled={busy||uncertain}/>在新会话中继续</label></details>
   {execution==='task'&&<p className="revision-warning">只切换对话历史，不撤销已有文件修改。继续后会执行{edit?'修改后的':'原来的'}请求。</p>}
   {uncertain&&<p role="status" className="revision-warning">上次提交结果待确认。再次点击使用同一操作编号，不会重复派发。</p>}
   {error&&<p className="inline-error" role="alert">{error}</p>}
   <div className="revision-buttons"><button className="outline" type="button" disabled={busy} onClick={onClose}>取消</button><button className="primary" disabled={busy||!preview||!text.trim()}>{busy?<LoaderCircle className="spin" size={16}/>:edit?<Pencil size={15}/>:<RotateCw size={15}/>}{busy?'正在准备':uncertain?'重试确认':edit?'保存并继续':execution==='answer'?'确认重新回答':'确认重新执行'}</button></div>
  </>}</form>
 </dialog>;
}
