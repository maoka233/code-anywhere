import type {AgyAttachment} from '../shared/agy-attachments.js';
import React,{useEffect,useRef,useState} from 'react';
import {AgyNativeUndoDialog} from './AgyNativeUndoDialog.js';
import {History,LoaderCircle,RotateCcw,Send} from 'lucide-react';import {Modal} from './Modal.js';
import type {AgySession} from '../shared/agy.js';import type {AgyHistoryPoint,AgyHistoryVersion,AgyHistoryView,AgyRewindPreview,AgyRewindReceipt} from '../shared/agy-history.js';
import './claude-history.css';import './agy-history.css';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
export interface AgyHistorySelection {messageId?:string;versionId?:string;edit?:boolean;regenerate?:boolean;}
interface Pending {mode:'rewind'|'edit'|'switch';body:any;send?:{operation_id:string;message:string;attachments?:string[]};stage:'history'|'send'|'send-not-started';}
function LegacyAgyHistoryDialog({session,selection,api,onClose,onChanged}:{session:AgySession;selection:AgyHistorySelection;api:Api;onClose:()=>void;onChanged:(draft?:string,note?:string,attachments?:AgyAttachment[])=>void}){
 const root='/agy-chat/'+session.id,storage='pa.agy.history.pending.'+session.id;
 const [points,setPoints]=useState<AgyHistoryPoint[]>([]),[versions,setVersions]=useState<AgyHistoryVersion[]>([]),[target,setTarget]=useState(''),[preview,setPreview]=useState<AgyRewindPreview|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[edit,setEdit]=useState(!!selection.edit||!!selection.regenerate),[text,setText]=useState(''),[epoch,setEpoch]=useState(0);
 const [pending,setPending]=useState<Pending|null>(()=>{try{const p=JSON.parse(localStorage.getItem(storage)||'null');return p&&p.body?.operation_id&&['history','send','send-not-started'].includes(p.stage)?p:null;}catch{return null;}});
 const editor=useRef<HTMLTextAreaElement>(null),edited=useRef(false);
 const current=useRef(pending),mounted=useRef(true);current.current=pending;
 const remember=(value:Pending|null)=>{current.current=value;if(value)localStorage.setItem(storage,JSON.stringify(value));else localStorage.removeItem(storage);if(mounted.current)setPending(value);};
 useEffect(()=>{mounted.current=true;let cancel=false;const load:Promise<Partial<AgyHistoryView>&{versions:AgyHistoryVersion[]}>=selection.versionId?api<{versions:AgyHistoryVersion[]}>(root+'/history/versions'):api<AgyHistoryView>(root+'/history');
  void load.then(value=>{if(cancel)return;setVersions(value.versions);if(value.points){setPoints(value.points);const point=selection.messageId?value.points.find(p=>p.messageId===selection.messageId||p.id===selection.messageId):value.points.at(-1);if(point){setTarget(point.id);if(!edited.current)setText(point.text);}else if(selection.messageId)setError('这条消息没有可核对的原生回退点，原历史没有改变。');if(!value.canChange)setError(value.reason||'当前会话不能回退');}}).catch(e=>!cancel&&setError(e.message)).finally(()=>!cancel&&setLoading(false));return()=>{cancel=true;mounted.current=false;};
 },[session.id]);
 useEffect(()=>{if(!target||selection.versionId||pending)return;let cancel=false;setPreview(null);setLoading(true);setError('');void api<AgyRewindPreview>(root+'/rewind-preview',{target}).then(v=>{if(!cancel)setPreview(v);}).catch(e=>!cancel&&setError(e.message)).finally(()=>!cancel&&setLoading(false));return()=>{cancel=true;};},[target,selection.versionId,epoch]);
 function finish(draft?:string,note?:string,attachments?:AgyAttachment[]){remember(null);onChanged(draft,note,attachments);}
 async function recover(p:Pending){
  const operation=p.stage==='history'?p.body.operation_id:p.send?.operation_id;if(!operation)return;
  const result=await api<any>(root+'/operations/'+operation);
  if(result.state==='done'){
   if(p.stage==='history'&&p.mode==='edit'){remember({...p,stage:'send-not-started'});setError('回退已经完成，旧分支已保留。确认后发送修改后的消息；不会自动重复发送。');}
   else finish(p.stage==='history'?result.result?.draft:'',p.stage==='history'?'对话历史已切换，项目文件未回滚。':'修改后的消息已提交一次。',p.stage==='history'?result.result?.attachments:undefined);
  }else if(p.stage==='history'&&result.state==='failed'&&result.result?.currentBranchUnchanged){remember(null);setEpoch(v=>v+1);setError('原生回退未完成，当前分支没有切换。可以重新预览；不会重复派发旧操作。');
  }else if(result.state==='not_started'){
   if(p.stage==='history'){remember(null);setEpoch(v=>v+1);setError('原操作没有开始，请重新核对预览后确认。');}
   else{remember({...p,stage:'send-not-started'});setError('回退已完成，修改后的消息尚未发送。可以确认发送。');}
  }else setError('原操作结果仍待核对，当前不会重新回退或重发。请稍后核对原操作。');
 }
 async function sendEdited(p:Pending){if(!p.send)throw Error('没有待发送的新消息');const staged={...p,stage:'send' as const};remember(staged);
  try{await api(root+'/send',p.send);finish('',selection.regenerate?'已提交重新生成；旧回复与项目文件保留。':'已回退并发送修改后的消息；旧分支与项目文件保留。');}catch(e:any){setError(e.message);await recover(staged).catch(()=>setError('发送回执未收到，请核对原操作；不会自动重复发送。'));}
 }
 async function submit(){if(busy)return;setBusy(true);setError('');try{
  if(current.current){const p=current.current;if(p.stage==='send-not-started')await sendEdited(p);else await recover(p);return;}
  if(!selection.versionId&&!preview?.canRewind)return;
  const p:Pending=selection.versionId?{mode:'switch',stage:'history',body:{operation_id:crypto.randomUUID(),version_id:selection.versionId,revision:session.revision}}:{mode:edit?'edit':'rewind',stage:'history',body:{operation_id:crypto.randomUUID(),target:preview!.point.id,expected_revision:preview!.revision},...(edit?{send:{operation_id:crypto.randomUUID(),message:(editor.current?.value??text).trim(),...preview!.point.attachments?.length?{attachments:preview!.point.attachments.map(a=>a.id)}:{}}}:{})};
  if(p.send&&(!p.send.message||p.send.message.length>64000||/^\s*\//.test(p.send.message)))throw Error('请输入不以 /命令开头的新消息（最多 64000 字符）');remember(p);
  try{const result=await api<AgyRewindReceipt>(root+(selection.versionId?'/history/switch':'/rewind'),p.body);if(p.mode==='edit')await sendEdited(p);else finish(result.draft,'已切换对话历史；原分支保留，项目文件未回滚。',result.attachments);}
  catch(e:any){setError(e.message);await recover(current.current||p).catch(()=>setError('回执未收到，请核对原操作；不会自动再回退一次。'));}
 }catch(e:any){setError(e.message);}finally{if(mounted.current)setBusy(false);}}
 const version=versions.find(v=>v.id===selection.versionId),invalid=edit&&(!text.trim()||text.length>64000||/^\s*\//.test(text));
 return <Modal title={selection.versionId?'切换 Antigravity 历史分支':selection.regenerate?'重新生成这条回复':edit?'修改后重新发送':'回退到这条消息之前'} onClose={()=>!busy&&onClose()} className="cc-dialog cc-history-dialog agy-history-dialog">
  {selection.versionId?<><p>切换到「{version?.title||'所选分支'}」，在同一个会话中查看和继续。当前分支也会保留。</p><p className="cc-muted">只切换原生对话上下文，不恢复项目文件，不重复执行旧任务。</p></>:<>
   <label>原生消息回退点<select aria-label="Antigravity 回退点" value={target} disabled={busy||!!pending||!!selection.regenerate} onChange={e=>{if(e.target.value===target)return;edited.current=false;setTarget(e.target.value);setText(points.find(p=>p.id===e.target.value)?.text||'');}}><option value="" disabled>选择一条消息</option>{points.map((p,i)=><option key={p.id} value={p.id} disabled={!p.canRewind}>{i+1}. {p.text.slice(0,90)}{!p.canRewind?' · 暂不可回退':''}</option>)}</select></label>
   {loading?<p><LoaderCircle className="spin" size={15}/> 正在核对原生历史…</p>:!points.length?<p>尚无可读取的原生用户消息。</p>:preview&&<><blockquote className="cc-rewind-prompt">{preview.point.text}</blockquote>{!!preview.point.attachments?.length&&<p className="agy-history-attachments">原消息附件：{preview.point.attachments.map(a=>a.name).join('、')}。{edit?'会与修改后的消息一并发送。':'回退后会一并放回草稿。'}</p>}<p>回到发送这条消息之前，当前分支中的后续 {preview.messagesAfter} 条记录将保留为旧分支。模型后续使用回退后的真实上下文。</p>{!preview.canRewind&&<p className="inline-error">{preview.reason}</p>}</>}
   <p className="agy-history-preserved">仅回退对话。项目文件保持现状，已执行的命令或外部操作不会撤销，也不会自动重做。</p>
   {!selection.regenerate&&<label className="agy-history-edit-toggle"><input type="checkbox" checked={edit} disabled={busy||!!pending} onChange={e=>setEdit(e.target.checked)}/> 修改这条消息，并在确认后重新发送</label>}
   {edit&&<p className="agy-history-preserved">这将重新提交这一轮用户请求，模型可能再次调用工具。已经产生的文件修改或外部操作不会自动撤销；请确认后再执行。</p>}
   {edit&&!selection.regenerate&&<label>修改后的消息<textarea ref={editor} aria-label="修改后的 Antigravity 消息" rows={5} value={pending?.send?.message??text} readOnly={!!pending} disabled={busy||loading||!preview||preview.point.id!==target} onInput={e=>{edited.current=true;setText(e.currentTarget.value);}} onChange={e=>{edited.current=true;setText(e.target.value);}} maxLength={64000}/></label>}
   {!edit&&<p className="cc-muted">原消息会放回输入框，供你继续编辑；本操作不会发送消息。</p>}
  </>}
  {error&&<p className="inline-error" role="alert">{error}{!pending&&!selection.versionId&&<button type="button" className="text-button" onClick={()=>setEpoch(v=>v+1)}>重新预览</button>}</p>}
  {pending&&<p className="cc-muted">保留原操作编号和回执，刷新页面后仍可核对，不会重复回退。</p>}
  <div className="modal-actions"><button type="button" className="cc-secondary" disabled={busy} onClick={onClose}>{pending?'稍后核对':'取消'}</button><button type="button" className="cc-primary" disabled={busy||(!pending&&(loading||(!selection.versionId&&(!preview?.canRewind||invalid))))} onClick={()=>void submit()}>{busy?<LoaderCircle className="spin" size={15}/>:edit?<Send size={15}/>:selection.versionId?<History size={15}/>:<RotateCcw size={15}/>}{busy?'正在处理…':pending?pending.stage==='send-not-started'?'发送已修改消息':'核对原操作':selection.versionId?'确认切换分支':selection.regenerate?'确认重新生成':edit?'确认回退并发送':'确认回退'}</button></div>
 </Modal>;
}
export function AgyHistoryDialog(props:React.ComponentProps<typeof LegacyAgyHistoryDialog>){
 const legacy=!!props.selection.versionId||!!localStorage.getItem('pa.agy.history.pending.'+props.session.id);
 return legacy?<LegacyAgyHistoryDialog {...props}/>:<AgyNativeUndoDialog {...props}/>;
}
export function AgyBranchControls({versions,disabled,onSelect}:{versions:AgyHistoryVersion[];disabled:boolean;onSelect:(id:string)=>void}){
 if(versions.length<2)return null;return <div className="agy-branch-controls"><History size={15}/><label>历史分支<select aria-label="Antigravity 历史分支" value={versions.find(v=>v.current)?.id||''} disabled={disabled} onChange={e=>onSelect(e.target.value)}>{versions.map((v,i)=><option key={v.id} value={v.id}>{i+1}. {v.title}</option>)}</select></label><small>{versions.length} 个分支 · 文件不回滚</small></div>;
}
