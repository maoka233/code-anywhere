import type {AgyAttachment} from '../shared/agy-attachments.js';
import React,{useEffect,useRef,useState} from 'react';
import {LoaderCircle,RotateCcw,History} from 'lucide-react';
import {Modal} from './Modal.js';import type {AgySession} from '../shared/agy.js';
import type {AgyHistorySelection} from './AgyHistoryDialog.js';
import type {AgyNativeUndoMode,AgyNativeUndoView,AgyNativeUndoPreview,AgyNativeUndoReceipt} from '../shared/agy-history.js';
import './agy-native-undo.css';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
interface Pending {kind:'native-rewind'|'native-restore';body:any;send?:{operation_id:string;message:string;attachments?:string[]};stage:'undo'|'send'|'send-confirm';}
export function AgyNativeUndoDialog({session,selection,api,onClose,onChanged}:{session:AgySession;selection:AgyHistorySelection;api:Api;onClose:()=>void;onChanged:(draft?:string,note?:string,attachments?:AgyAttachment[])=>void}){
 const base='/agy-chat/'+session.id,storage='pa.agy.nativeUndo.pending.'+session.id;
 const [view,setView]=useState<AgyNativeUndoView|null>(null),[preview,setPreview]=useState<AgyNativeUndoPreview|null>(null),[target,setTarget]=useState(''),[backup,setBackup]=useState(''),[tab,setTab]=useState<'undo'|'backup'>('undo');
 const [recovery,setRecovery]=useState<{operationId:string;backupId:string}|null>(null);
 const [mode,setMode]=useState<AgyNativeUndoMode>('conversation'),[confirmed,setConfirmed]=useState(false),[text,setText]=useState(''),[edit,setEdit]=useState(!!selection.edit||!!selection.regenerate),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[epoch,setEpoch]=useState(0);
 const [pending,setPending]=useState<Pending|null>(()=>{try{return JSON.parse(localStorage.getItem(storage)||'null');}catch{return null;}});
 const current=useRef(pending),mounted=useRef(true),editor=useRef<HTMLTextAreaElement>(null);current.current=pending;
 const remember=(p:Pending|null)=>{current.current=p;if(p)localStorage.setItem(storage,JSON.stringify(p));else localStorage.removeItem(storage);if(mounted.current)setPending(p);};
 useEffect(()=>{mounted.current=true;let cancelled=false;setLoading(true);void api<AgyNativeUndoView>(base+'/native-history').then(v=>{if(cancelled)return;setView(v);if(v.pending&&!current.current)remember({kind:v.pending.kind,body:{operation_id:v.pending.operationId},stage:'undo'});const point=selection.messageId?v.points.find(p=>p.messageId===selection.messageId||p.id===selection.messageId):v.points.at(-1);if(point){setTarget(point.id);setText(point.text);}if(!backup&&v.backups.length)setBackup(v.backups[0].id);}).catch(e=>!cancelled&&setError(e.message)).finally(()=>!cancelled&&setLoading(false));return()=>{cancelled=true;mounted.current=false;};},[session.id,epoch]);
 useEffect(()=>{if(pending&&!recovery||!(tab==='undo'?target:backup))return;let cancelled=false;setPreview(null);setConfirmed(false);setLoading(true);setError('');const path=tab==='undo'?'/native-rewind-preview':'/native-backup-preview';const body=tab==='undo'?{target,mode}:{backup_id:backup,mode,...recovery?{recovery_operation_id:recovery.operationId}:{}};void api<AgyNativeUndoPreview>(base+path,body).then(p=>{if(!cancelled)setPreview(p);}).catch(e=>!cancelled&&setError(e.message)).finally(()=>!cancelled&&setLoading(false));return()=>{cancelled=true;};},[target,backup,mode,tab,epoch,!!pending,recovery?.operationId]);
 const finish=(draft?:string,note?:string,attachments?:AgyAttachment[])=>{remember(null);onChanged(draft,note,attachments);};
 async function recover(p:Pending){
  let record=await api<any>(base+'/operations/'+(p.stage==='undo'?p.body.operation_id:p.send?.operation_id));if(p.stage==='undo'&&['pending','uncertain'].includes(record.state))record=await api<any>(base+'/native-undo-reconcile',{operation_id:p.body.operation_id});
  if(record.state==='done'){
   if(p.stage==='undo'&&p.send){remember({...p,stage:'send-confirm'});setError('原生回退已完成。确认后发送这一轮新消息，不会重复回退。');}
   else finish(p.stage==='undo'?record.result?.draft:'',p.stage==='undo'?'已核对原生回退结果；没有重新派发。':'新消息已提交一次。',p.stage==='undo'?record.result?.attachments:undefined);
  }else if(record.state==='failed'&&record.result?.currentBranchUnchanged){remember(null);setEpoch(v=>v+1);setError('原生操作没有改变当前状态。请重新预览后确认。');}
  else if(record.state==='not_started'){if(p.stage==='undo'){remember(null);setEpoch(v=>v+1);setError('原操作没有开始，请重新预览。');}else{remember({...p,stage:'send-confirm'});setError('回退已完成，新消息没有发送。确认后再发送。');}}
  else setError('结果仍待核对，已保留回退前备份；不会再次执行回退或重复发送。');
 }
 async function send(p:Pending){if(!p.send)throw Error('缺少待发送消息');const next={...p,stage:'send' as const};remember(next);try{await api(base+'/send',p.send);finish('',selection.regenerate?'已按原生历史重新生成；回退前备份保留。':'已回退并提交修改后的消息。');}catch(e:any){setError(e.message);await recover(next).catch(()=>setError('发送回执待核对，不会自动重发。'));}}
 async function submit(){if(busy)return;setBusy(true);setError('');try{
  if(current.current&&!recovery){if(current.current.stage==='send-confirm')await send(current.current);else await recover(current.current);return;}
  if(!preview?.canRewind||preview.contract!=='native-direct-v1'||mode==='conversation-files'&&!confirmed)return;
  const content=(editor.current?.value??text).trim();if(tab==='undo'&&edit&&(!content||/^\s*\//.test(content)))throw Error('请输入有效的新消息，不要使用斜杠命令');
  const p:Pending={kind:tab==='undo'?'native-rewind':'native-restore',stage:'undo',body:{operation_id:crypto.randomUUID(),contract:'native-direct-v1',...(tab==='undo'?{target:preview.point!.id}:{backup_id:backup,...recovery?{recovery_operation_id:recovery.operationId}:{}}),expected_revision:preview.revision,mode,...mode==='conversation-files'?{files_confirmed:true}:{}},...tab==='undo'&&edit?{send:{operation_id:crypto.randomUUID(),message:content,...preview.point?.attachments?.length?{attachments:preview.point.attachments.map(a=>a.id)}:{}}}:{}};setRecovery(null);remember(p);
  try{const r=await api<AgyNativeUndoReceipt>(base+(tab==='undo'?'/native-rewind':'/native-backup-restore'),p.body);if(p.send)await send(p);else finish(r.draft,tab==='backup'?'原生对话备份已恢复，没有发送任务。':mode==='conversation'?'已原生回退对话，项目文件保持现状。':'已原生回退，并撤销预览中的文件更改。',r.attachments);}
  catch(e:any){setError(e.message);await recover(current.current||p).catch(()=>setError('回执待核对，请核对原操作；不会重新执行。'));}
 }catch(e:any){setError(e.message);}finally{if(mounted.current)setBusy(false);}}
 const title=tab==='backup'?'恢复原生对话备份':selection.regenerate?'重新生成这条回复':edit?'修改后重新发送':'回退到这条消息之前';
 const invalid=tab==='undo'&&edit&&(!text.trim()||text.length>64000||/^\s*\//.test(text));
 return <Modal title={title} onClose={()=>!busy&&onClose()} className="cc-dialog cc-history-dialog agy-native-undo-dialog">
  {(!pending||recovery)&&<>
   {!!view?.backups.length&&!selection.regenerate&&!recovery&&<div className="agy-undo-tabs" role="group" aria-label="原生历史操作"><button className={tab==='undo'?'selected':''} disabled={busy} onClick={()=>setTab('undo')}>回退对话</button><button className={tab==='backup'?'selected':''} disabled={busy} onClick={()=>{setTab('backup');setMode('conversation');}}>回退前备份</button></div>}
   {tab==='undo'?<label>回退位置<select aria-label="Antigravity 回退点" value={target} disabled={busy||!!selection.regenerate} onChange={e=>{setTarget(e.target.value);setText(view?.points.find(p=>p.id===e.target.value)?.text||'');}}><option value="" disabled>选择一条消息</option>{view?.points.map((p,i)=><option key={p.id} value={p.id} disabled={!p.canRewind}>{i+1}. {p.text.slice(0,70)}{!p.canRewind?' · 无法核对':''}</option>)}</select></label>:<label>回退前备份<select aria-label="Antigravity 原生备份" value={backup} disabled={busy||!!recovery} onChange={e=>setBackup(e.target.value)}>{view?.backups.map(b=><option key={b.id} value={b.id}>{new Date(b.createdAt).toLocaleString()} · {b.title}</option>)}</select></label>}
   <label>处理范围<select aria-label="Antigravity 回退范围" value={mode} disabled={busy} onChange={e=>setMode(e.target.value as AgyNativeUndoMode)}><option value="conversation">仅回退对话，保留当前文件</option><option value="conversation-files">{tab==='undo'?'同时撤销文件更改':'同时恢复备份文件'}</option></select></label>
   {loading?<p role="status"><LoaderCircle className="spin" size={15}/> 正在核对原生历史和当前文件…</p>:preview&&<>
    {preview.point&&<blockquote className="cc-rewind-prompt">{preview.point.text}</blockquote>}{!!preview.point?.attachments?.length&&<p className="agy-history-attachments">原消息附件：{preview.point.attachments.map(a=>a.name).join('、')}。{edit?'确认后会与修改后的消息一并发送。':'回退后会一并放回草稿，不自动发送。'}</p>}
    <p>{tab==='undo'?`回到这条消息发送之前，移除当前上下文之后的 ${preview.nativeStepsAfter} 个原生步骤。`:'恢复所选备份中的真实原生历史，不发送模型任务。'}{preview.sameNativeId?'原生会话 ID 保持不变。':'使用备份对应的原生会话。'}不会为回退新建分支。</p>
    {!preview.canRewind&&<p className="inline-error">{preview.reason}</p>}
    {mode==='conversation-files'&&<section className="agy-undo-files" aria-label="原生文件撤销预览"><strong>{preview.files.length} 个文件</strong>{preview.files.map((f,i)=><details key={f.path}><summary>{f.action==='delete'?'删除':f.action==='create'?'恢复':'修改'} · {f.path}</summary><pre>{f.diff}</pre></details>)}{!preview.files.length&&<p>原生预览没有列出需要变更的文件。</p>}</section>}
   </>}
   <p className="agy-history-preserved">{mode==='conversation'?'只回退模型对话上下文，项目文件不变。':'仅处理上方预览中原生已跟踪的文件；终端命令、提交、网络请求等外部操作不会自动撤销。'}操作前会保存独立备份。</p>
   {mode==='conversation-files'&&<label className="agy-undo-confirm"><input type="checkbox" aria-label="确认原生文件撤销" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||loading||!preview?.canRewind}/>我已核对文件差异，确认执行这些文件变更。</label>}
   {tab==='undo'&&!selection.regenerate&&<label className="agy-history-edit-toggle"><input type="checkbox" checked={edit} disabled={busy} onChange={e=>setEdit(e.target.checked)}/>修改这条消息，并在确认后重新发送</label>}
   {tab==='undo'&&edit&&<p className="agy-history-preserved">重新提交这一轮后，模型可能再次调用工具。请核对已执行的操作，再确认发送。</p>}
   {tab==='undo'&&edit&&!selection.regenerate&&<label>修改后的消息<textarea ref={editor} aria-label="修改后的 Antigravity 消息" rows={4} maxLength={64000} value={text} disabled={busy||loading||!preview||preview.point?.id!==target} onChange={e=>setText(e.target.value)}/></label>}
  </>}
  {pending&&!recovery&&<><p>原操作编号和回退前备份已保留。刷新页面不会重复执行；请核对原操作。</p>{pending.stage==='undo'&&view?.backups.some(b=>b.id===pending.body.operation_id)&&<button type="button" className="outline" disabled={busy} onClick={()=>{setRecovery({operationId:pending.body.operation_id,backupId:pending.body.operation_id});setBackup(pending.body.operation_id);setTab('backup');setMode('conversation');setPreview(null);}}>预览恢复回退前备份</button>}</>}
  {error&&<p className="inline-error" role="alert">{error}{!pending&&<button className="text-button" onClick={()=>setEpoch(v=>v+1)}>重新预览</button>}</p>}
  <div className="modal-actions"><button type="button" className="cc-secondary" disabled={busy} onClick={onClose}>{pending?'稍后核对':'取消'}</button><button type="button" className="cc-primary" disabled={busy||((!pending||!!recovery)&&(loading||!preview?.canRewind||invalid||mode==='conversation-files'&&!confirmed))} onClick={()=>void submit()}>{busy?<LoaderCircle className="spin" size={15}/>:tab==='backup'?<History size={15}/>:<RotateCcw size={15}/>}{busy?'正在处理…':pending&&!recovery?pending.stage==='send-confirm'?'发送已修改消息':'核对原操作':tab==='backup'?'确认恢复备份':selection.regenerate?'确认重新生成':edit?'确认回退并发送':mode==='conversation-files'?'确认回退并撤销文件':'确认回退'}</button></div>
 </Modal>;
}
