import React,{useEffect,useRef,useState} from 'react';
import {LoaderCircle,RotateCcw,History,ChevronLeft,ChevronRight} from 'lucide-react';
import {Modal} from './Modal.js';
import './claude-history.css';
import type {ChatSession} from '../shared/claude-chat.js';
import type {ClaudeHistoryPoint,ClaudeHistoryVersion,ClaudeRewindMode,ClaudeRewindPreview,ClaudeRewindReceipt} from '../shared/claude-history.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
export function ClaudeVersionControls({versions,onSelect,disabled=false}:{versions:ClaudeHistoryVersion[];onSelect:(id:string)=>void;disabled?:boolean}){
 if(versions.length<2)return null;const index=versions.findIndex(v=>v.current);
 return <div className="cc-history-switch" aria-label="Claude 对话历史版本"><button type="button" aria-label="上一个 Claude 对话版本" disabled={disabled||index<=0} onClick={()=>onSelect(versions[index-1].id)}><ChevronLeft size={14}/></button><span title={versions[index]?.title}>版本 {index+1}/{versions.length}</span><button type="button" aria-label="下一个 Claude 对话版本" disabled={disabled||index<0||index>=versions.length-1} onClick={()=>onSelect(versions[index+1].id)}><ChevronRight size={14}/></button></div>;
}
export function ClaudeHistoryDialog({session,selection,api,onClose,onChanged}:{session:ChatSession;selection:{messageId?:string;versionId?:string};api:Api;onClose:()=>void;onChanged:(draft?:string,note?:string)=>void}){
 const [points,setPoints]=useState<ClaudeHistoryPoint[]>([]),[versions,setVersions]=useState<ClaudeHistoryVersion[]>([]),[target,setTarget]=useState(''),[mode,setMode]=useState<ClaudeRewindMode>('conversation');
 const [previewEpoch,setPreviewEpoch]=useState(0);
 const [preview,setPreview]=useState<ClaudeRewindPreview|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const operation=useRef(crypto.randomUUID()),submitted=useRef<any>(null),storage='pa.claude.history.pending.'+session.id;
 useEffect(()=>{let cancelled=false;api<any>('/claude-chat/'+session.id+'/history').then(data=>{if(cancelled)return;setPoints(data.points);setVersions(data.versions);const matched=data.points.find((p:ClaudeHistoryPoint)=>p.messageId===selection.messageId||p.id===selection.messageId);setTarget(selection.messageId?(matched?.id||''):(data.points.at(-1)?.id||''));if(selection.messageId&&!matched)setError('这条旧消息没有可核对的原生编号，请在列表中明确选择回退点。');try{const saved=localStorage.getItem(storage);if(saved){const p=JSON.parse(saved);if(p.version_id===selection.versionId||(!p.version_id&&!selection.versionId)){submitted.current=p;operation.current=p.operation_id;setUncertain(true);if(p.target){setTarget(p.target);setMode(p.mode);}}}}catch{} }).catch(e=>!cancelled&&setError(e.message)).finally(()=>!cancelled&&setLoading(false));return()=>{cancelled=true;};},[session.id]);
 useEffect(()=>{if(!target||selection.versionId)return;let cancelled=false;setLoading(true);setPreview(null);setError('');api<ClaudeRewindPreview>('/claude-chat/'+session.id+'/rewind-preview',{target,mode}).then(p=>{if(!cancelled)setPreview(p);}).catch(e=>!cancelled&&setError(e.message)).finally(()=>!cancelled&&setLoading(false));return()=>{cancelled=true;};},[target,mode,session.id,selection.versionId,previewEpoch]);
 async function submit(){if(busy||(!selection.versionId&&!preview?.canRewind&&!uncertain))return;setBusy(true);setError('');
  const body=submitted.current||(selection.versionId?{operation_id:operation.current,version_id:selection.versionId,revision:session.revision}:{operation_id:operation.current,target,mode,expected_revision:preview!.revision});
  submitted.current=body;localStorage.setItem(storage,JSON.stringify(body));
  try{const result=await api<ClaudeRewindReceipt>('/claude-chat/'+session.id+(selection.versionId?'/history/switch':'/rewind'),body);localStorage.removeItem(storage);onChanged(result.draft,result.files?(result.files.skippedLinks?`原生文件恢复已执行，但跳过 ${result.files.skippedLinks} 个文件，请核对；没有重新运行任务`:'原生文件恢复已执行，请核对结果；没有重新运行任务'):undefined);}
  catch(e:any){setError(e.message);setUncertain(true);
   try{const op=await api<any>('/claude-chat/'+session.id+'/history/operations/'+body.operation_id);
    if(op.state==='done'&&op.result){localStorage.removeItem(storage);onChanged(op.result.draft,op.result.files?.skippedLinks?'原生恢复跳过了部分文件，请核对':undefined);return;}
    if(op.state==='not_started'){submitted.current=null;localStorage.removeItem(storage);setUncertain(false);setPreview(null);}
    else if(op.state==='uncertain')setError(e.message+'；执行结果待核对，不会再次派发。');
   }catch{/* An unavailable receipt cannot authorize a replacement operation. */}
  }finally{setBusy(false);}
 }
 const version=versions.find(v=>v.id===selection.versionId);
 return <Modal title={selection.versionId?'切换对话版本':'回退 / 编辑历史消息'} onClose={()=>!busy&&onClose()} className="cc-dialog cc-history-dialog">
  {selection.versionId?<><p>切换到“{version?.title||'所选历史版本'}”，仍在当前会话中查看和继续。</p><p className="cc-muted">不会切换项目文件，不会运行任何历史工具或重新提交任务。</p></>:<>
   <label>原生回退点<select aria-label="Claude 回退点" value={target} disabled={busy||uncertain} onChange={e=>setTarget(e.target.value)}><option value="" disabled>请选择原生回退点</option>{points.map((p,i)=><option key={p.id} value={p.id}>{i+1}. {p.text.slice(0,90)}</option>)}</select></label>
   {!loading&&!points.length&&<p>这个会话还没有可读取的原生用户消息。</p>}
   <label>回退范围<select aria-label="Claude 回退范围" value={mode} disabled={busy||uncertain} onChange={e=>setMode(e.target.value as ClaudeRewindMode)}><option value="conversation">仅回退对话，保留文件</option><option value="files">仅恢复文件，保留对话</option><option value="both">恢复文件并回退对话</option></select></label>
   {loading?<p><LoaderCircle className="spin" size={15}/> 正在读取原生历史与检查点…</p>:preview&&<>
    <blockquote className="cc-rewind-prompt">{preview.point.text}</blockquote>
    {mode!=='files'&&<p>回到发送这条消息之前，将原文放回输入框供你编辑。后续记录保留为当前会话的历史版本，不会新增侧栏会话，也不会自动发送。旧版文件检查点保留在原始版本，新分出的原生历史从后续操作重新积累文件检查点。</p>}
    {mode!=='conversation'&&<><p>原生预览：{preview.files?.filesChanged?.length||0} 个文件，+{preview.files?.insertions||0} / −{preview.files?.deletions||0} 行。</p><ul className="cc-rewind-files">{preview.files?.filesChanged?.map(path=><li key={path}>{path}</li>)}</ul><p className="cc-muted">只恢复 Claude 原生文件工具记录的改动。Bash、外部操作及大多数子代理修改不在此范围；旧会话可能没有快照。以原生返回结果为准，不等于 Git 回滚。</p></>}
    {!preview.canRewind&&<p className="inline-error">{preview.reason}</p>}
   </>}
  </>}
  {error&&<p role="alert" className="inline-error">{error}{!uncertain&&!selection.versionId&&<button type="button" className="text-button" onClick={()=>setPreviewEpoch(v=>v+1)}>重新预览</button>}</p>}
  {uncertain&&<p className="cc-muted">上次操作结果需要核对。重试沿用相同操作编号，不会自动再回退一次。</p>}
  <div className="modal-actions"><button type="button" className="cc-secondary" onClick={onClose} disabled={busy}>取消</button><button type="button" className="cc-primary" disabled={busy||loading||(!selection.versionId&&!preview?.canRewind&&!uncertain)} onClick={()=>void submit()}>{busy?<LoaderCircle size={15} className="spin"/>:selection.versionId?<History size={15}/>:<RotateCcw size={15}/>} {busy?'正在处理':uncertain?'核对原操作':selection.versionId?'确认切换':mode==='files'?'确认恢复文件':'确认回退'}</button></div>
 </Modal>;
}
