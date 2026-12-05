import {agyRunErrorTitle,agyResultEvidenceLabel} from '../shared/agy-result-view.js';
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Menu,Plus,X,ChevronDown,Settings2,ArrowUp,Square,LoaderCircle,ArrowDown,Download,ShieldCheck,Check,Trash2,MessageCircleQuestion,History} from 'lucide-react';
import {AppSidebar,SidebarRow} from './AppSidebar.js';
import {ConnectionStatus} from './ConnectionStatus.js';
import {WorkspaceSessionTree} from './WorkspaceSessionTree.js';
import {WorkspaceDialog} from './WorkspaceDialog.js';
import {WorkspaceActionDialog} from './WorkspaceActions.js';
import {SessionMenu} from './SessionActions.js';
import {PairScreen} from './PairScreen.js';
import {Modal} from './Modal.js';
import {InlineSelect} from './InlineSelect.js';
import {ComposerSelectors} from './ComposerSelectors.js';
import {ClaudeMessages,ClaudeRunStatus} from './ClaudeChatMessages.js';
import {RunFinish} from './RunFinish.js';
import {useChatViewport} from './useChatViewport.js';
import {clearWorkspaceLocalState} from './workspace-client.js';
import {sidebarSessions} from '../shared/sidebar-sessions.js';
import {toolSummary} from '../shared/tool-summary.js';
import type {Workspace} from '../shared/types.js';
import type {WorkspaceSelection} from '../shared/workspace-actions.js';
import type {SessionAction} from '../shared/session-actions.js';
import {applyAgyPatch,agyRunning,agyEffortLabels,agyPermissionLabels,type AgySession,type AgySnapshot,type AgyRun,type AgyStatus,type AgyPatch,type AgyApproval,type AgyEffort,type AgyPermission} from '../shared/agy.js';
import {AgyEffortSelect} from './AgyEffortSelect.js';
import {AgyFunctions} from './AgyFunctions.js';
import {AgyHistoryDialog,AgyBranchControls,type AgyHistorySelection} from './AgyHistoryDialog.js';
import type {AgyHistoryVersion} from '../shared/agy-history.js';
import {agyNeedsReconcile,type AgyPulse} from '../shared/agy-live-sync.js';
import {LiveSync,bindLiveSync,type ConnectionState} from './live-sync.js';
import {useConnectionAuth} from './connection-auth.js';
import {aggregateAccountModels,type AgyAccount} from '../shared/agy-accounts.js';
import {parseAgyUiCommand,defaultAgyLaunch,type AgyPanel} from '../shared/agy-controls.js';
import {useAgyAttachments} from './agy-attachments.js';
import {AgyAttachments} from './AgyAttachments.js';
import {AgyAttachmentPicker} from './AgyAttachmentPicker.js';
import {clipboardImages} from './clipboard-images.js';
import {inputMessage} from '../shared/image-input.js';
import './agy-attachments.css';
import './claude-chat.css';import './chat-layout.css';import './agy-chat.css';import {EngineMark} from './EngineMarks.js';import {AppearanceSettings,AppearanceButton} from './AppearanceSettings.js';import './ui-polish.css';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
type Outbox={operation_id:string;message:string;attachments?:string[]};
const base='/agy-chat/';
function readOutbox(id:string):Outbox|null{try{const value=JSON.parse(localStorage.getItem('pa.agy.outbox.'+id)||'null');return value&&typeof value.operation_id==='string'&&typeof value.message==='string'?value:null;}catch{return null;}}
function Approval({approval,api}:{approval:AgyApproval;api:Api}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[answers,setAnswers]=useState<Record<string,string|string[]>>({}),[message,setMessage]=useState('');const body=useRef<any>(null);
 const question=approval.kind==='question',plan=approval.kind==='plan',questions=question&&Array.isArray((approval.input as any).questions)?(approval.input as any).questions:[];
 function choose(q:any,value:string){const key=String(q.question||'');if(q.is_multi_select)setAnswers(old=>{const values=Array.isArray(old[key])?old[key] as string[]:[];return {...old,[key]:values.includes(value)?values.filter(x=>x!==value):[...values,value]};});else setAnswers(old=>({...old,[key]:value}));}
 async function answer(allow:boolean){if(busy)return;setBusy(true);setError('');body.current??={operation_id:crypto.randomUUID(),request_id:approval.id,allow,...question?{answers,message}:message?{message}:{}};
  try{await api(base+approval.session_id+'/answer',body.current);}catch(e:any){setError(e.message);if(e.status&&e.status<500)body.current=null;}finally{setBusy(false);}}
 const incomplete=question&&questions.some((q:any)=>{const value=answers[String(q.question||'')];return value===undefined||Array.isArray(value)&&!value.length||typeof value==='string'&&!value.trim();});
 return <section className="cc-approval" aria-label={question?'Antigravity 问题':plan?'Antigravity 计划审阅':'Antigravity 操作确认'}><header>{question?<MessageCircleQuestion size={20}/>:<ShieldCheck size={20}/>}<div><strong>{question?'Antigravity 想确认几个问题':plan?'审阅 Antigravity 实施计划':toolSummary(approval.tool,approval.input)}</strong><p>{question?'回答后会通过官方 Hook 注入当前任务。':plan?'批准后继续执行；也可以填写修改意见让原生任务继续修订。':approval.background?'后台任务正在等待确认。':'允许这一次操作？'} · {new Date(approval.expires_at).toLocaleTimeString()} 前有效</p></div></header>{question?questions.map((q:any,i:number)=>{const key=String(q.question||'问题 '+(i+1)),options=Array.isArray(q.options)?q.options:[];return <fieldset key={i} disabled={busy}><legend>{key}</legend><div className="cc-answer-options">{options.map((raw:any)=>{const label=typeof raw==='string'?raw:String(raw.label||raw.value||''),selected=Array.isArray(answers[key])?(answers[key] as string[]).includes(label):answers[key]===label;return <button type="button" key={label} role={q.is_multi_select?'checkbox':'radio'} aria-checked={selected} onClick={()=>choose(q,label)}><span>{label}{selected&&<Check size={15}/>}</span>{raw&&typeof raw==='object'&&raw.description&&<small>{raw.description}</small>}</button>;})}</div><input aria-label={'自定义回答：'+key} placeholder="或输入自己的答案" value={typeof answers[key]==='string'&&!options.some((raw:any)=>(typeof raw==='string'?raw:raw.label||raw.value)===answers[key])?answers[key] as string:''} onChange={e=>setAnswers(old=>({...old,[key]:e.target.value}))}/></fieldset>}):plan?<div className="cc-plan-text"><pre>{String((approval.input as any).plan||'计划 Artifact 已生成，可填写修改意见或直接批准。')}</pre></div>:<details><summary>查看完整参数</summary><pre>{JSON.stringify(approval.input,null,2)}</pre></details>}<input aria-label={question?'补充说明':plan?'计划修改意见':'拒绝时的补充说明'} value={message} onChange={e=>setMessage(e.target.value)} placeholder={question?'可补充整体要求':plan?'需要调整时填写；留空可直接批准':'可填写拒绝原因'}/><div className="modal-actions"><button className="outline" disabled={busy||plan&&!message.trim()} onClick={()=>void answer(false)}>{question?'取消本次提问':plan?'提交修改意见':'拒绝'}</button><button className="primary" disabled={busy||incomplete} onClick={()=>void answer(true)}>{busy?'正在提交':question?'提交答案':plan?'批准并继续':'允许这一次'}</button></div>{error&&<p className="inline-error" role="alert">{error}</p>}</section>;
}
function SessionDialog({kind,session,api,onClose,onChanged,onDeleted}:{kind:'rename'|'delete';session:AgySession;api:Api;onClose:()=>void;onChanged:(s:AgySession)=>void;onDeleted:(id:string)=>void}){
 const [name,setName]=useState(session.title),[preview,setPreview]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);const body=useRef<any>(null),operation=useRef(crypto.randomUUID());
 useEffect(()=>{let live=true;if(kind==='delete')void api(base+session.id+'/delete-preview').then(p=>{if(live)setPreview(p);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[kind,session.id]);
 async function submit(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');try{if(kind==='rename')onChanged(await api(base+session.id,{revision:session.revision,title:name.trim()},'PATCH'));else{body.current??={operation_id:operation.current,expected_revision:preview.revision,confirmed:true};await api(base+session.id,body.current,'DELETE');onDeleted(session.id);}}catch(e:any){setError(e.message);}finally{setBusy(false);}}
 return <Modal title={kind==='rename'?'重命名会话':'删除 Antigravity 会话？'} onClose={()=>{if(!busy)onClose();}} className="cc-dialog"><form onSubmit={e=>void submit(e)}>{kind==='rename'?<label>会话名称<input aria-label="会话名称" required maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>:<><strong>{session.title}</strong><p>删除应用内的会话、归档和执行记录，无法在应用内恢复。</p><p className="delete-preserved"><Check size={17}/>Mac 项目文件与 agy 原生历史保留，不会回滚已执行的操作。</p>{preview?<p>{preview.runCount} 次执行。{preview.reason}</p>:<p>正在核对执行状态…</p>}</>}{error&&<p className="inline-error" role="alert">{error}</p>}<div className="modal-actions"><button className="outline" type="button" disabled={busy} onClick={onClose}>取消</button><button className={kind==='delete'?'danger-button':'primary'} disabled={busy||(kind==='delete'?!preview?.canDelete:!name.trim())}>{busy?<LoaderCircle className="spin" size={16}/>:kind==='delete'?<Trash2 size={16}/>:<Check size={16}/>}{kind==='delete'?'确认删除':'保存'}</button></div></form></Modal>;
}
export default function AgyChatApp({api}:{api:Api}){
 useChatViewport();
 const leaving=useRef(false);
 useEffect(()=>{const hide=()=>{leaving.current=true;},show=()=>{leaving.current=false;};window.addEventListener('pagehide',hide);window.addEventListener('beforeunload',hide);window.addEventListener('pageshow',show);return()=>{leaving.current=true;window.removeEventListener('pagehide',hide);window.removeEventListener('beforeunload',hide);window.removeEventListener('pageshow',show);};},[]);
 const {auth,boot,bootError,recheck}=useConnectionAuth(api);const [error,setError]=useState(''),[notice,setNotice]=useState('');
 const [sessions,setSessions]=useState<AgySession[]>([]),[workspaces,setWorkspaces]=useState<Workspace[]>([]),[runs,setRuns]=useState<AgyRun[]>([]),[status,setStatus]=useState<AgyStatus|null>(null);
 const [active,setActive]=useState(localStorage.getItem('pa.agy.active')||''),[snap,setSnap]=useState<AgySnapshot|null>(null),[connection,setConnection]=useState<ConnectionState>('connecting');
 const connected=connection==='online',syncController=useRef<LiveSync|null>(null);
 const [sidebar,setSidebar]=useState(false),[collapsed,setCollapsed]=useState(localStorage.getItem('pa.sidebarCollapsed')==='1'),[query,setQuery]=useState(''),[archived,setArchived]=useState(false);
 const [draft,setDraft]=useState(''),[outbox,setOutbox]=useState<Outbox|null>(null),[busy,setBusy]=useState(''),[panel,setPanel]=useState<'workspace'|'settings'|'model'|'bypass'|'records'|''>(''),[settingsTab,setSettingsTab]=useState<'engine'|'appearance'>('engine'),[workspaceAdd,setWorkspaceAdd]=useState(false),[model,setModel]=useState(''),[accounts,setAccounts]=useState<AgyAccount[]>([]);
 const [functionsPanel,setFunctionsPanel]=useState<AgyPanel|null>(null);
 const [historySelection,setHistorySelection]=useState<AgyHistorySelection|null>(null),[historyVersions,setHistoryVersions]=useState<AgyHistoryVersion[]>([]),[historyPending,setHistoryPending]=useState(false);
 const [dialog,setDialog]=useState<{kind:'rename'|'delete';session:AgySession}|null>(null),[workspaceAction,setWorkspaceAction]=useState<WorkspaceSelection|null>(null),[atBottom,setAtBottom]=useState(true);
 const activeRef=useRef(active),snapRef=useRef(snap),epoch=useRef(0),cursor=useRef(0),viewCursor=useRef(0),frame=useRef<number|null>(null),queued=useRef<{seq:number;patches:AgyPatch[]}[]>([]),scroll=useRef<HTMLDivElement>(null),textarea=useRef<HTMLTextAreaElement>(null),bottom=useRef(true),sending=useRef(new Set<string>()),createIds=useRef(new Map<string,string>()),deleted=useRef(new Set<string>()),listTicket=useRef(0);
 const snapshotVersion=useRef(0),appliedVersion=useRef(0),snapshotReads=useRef(new Map<string,Promise<AgySnapshot|undefined>>()),flushPending=useRef<()=>void>(()=>{});
 activeRef.current=active;snapRef.current=snap;
 const [dragging,setDragging]=useState(false);
 const current=(snap?.session.id===active?snap.session:null)||sessions.find(s=>s.id===active),workspace=workspaces.find(w=>w.id===current?.workspace_id);
 const running=agyRunning(snap?.run?.state),background=snap?.tasks.filter(t=>['observed','running'].includes(t.state)).length||0;
 const manualAccount=current?.account_mode==='manual'||current?.account_mode===undefined&&!!current?.account_id;
 const availableModels=accounts.length?aggregateAccountModels(accounts,manualAccount?current?.account_id:undefined):status?.models||[];
 const selectedModel=availableModels.find(m=>m.value===current?.model);
 useEffect(()=>{if(!active||auth!=='paired'){setHistoryVersions([]);return;}let live=true;setHistoryPending(!!localStorage.getItem('pa.agy.history.pending.'+active)||!!localStorage.getItem('pa.agy.nativeUndo.pending.'+active)||!!snap?.metadata.nativeUndoPending);void api<{versions:AgyHistoryVersion[]}>(base+active+'/history/versions').then(v=>{if(live)setHistoryVersions(v.versions);}).catch(()=>{});return()=>{live=false;};},[active,auth,snap?.session.revision,snap?.metadata.nativeUndoPending,api]);
 const pendingHere=busy.endsWith(':'+active),catalog=sidebarSessions(sessions,workspaces,archived,query);
 const attachmentDisabled=!!outbox||sending.current.has(active)||!!current?.archived||historyPending;
 const attachmentState=useAgyAttachments(active,{api,blocked:attachmentDisabled,deleted:id=>deleted.current.has(id),onError:setError});
 const refreshLists=useCallback(async()=>{const ticket=++listTicket.current;const [data,spaces]=await Promise.all([api<{sessions:AgySession[];runs:AgyRun[];cursor:number}>('/agy-chat'),api<Workspace[]>('/workspaces')]);if(ticket===listTicket.current){setSessions(data.sessions.filter(s=>!deleted.current.has(s.id)));setRuns(data.runs);setWorkspaces(spaces);}return {...data,workspaces:spaces};},[api]);
 const refreshStatus=useCallback(async(silent=false)=>{try{setStatus(await api<AgyStatus>('/agy/status'));}catch(e:any){if(!silent)setError(e.message);}},[api]);
 function remove(id:string){deleted.current.add(id);localStorage.removeItem('pa.agy.control.pending.'+id);if(activeRef.current===id)setFunctionsPanel(null);localStorage.removeItem('pa.agy.draft.'+id);localStorage.removeItem('pa.agy.outbox.'+id);localStorage.removeItem('pa.agy.attachments.'+id);setSessions(v=>v.filter(s=>s.id!==id));setRuns(v=>v.filter(r=>r.session_id!==id));if(activeRef.current===id){++epoch.current;activeRef.current='';setActive('');setSnap(null);setDraft('');setOutbox(null);localStorage.removeItem('pa.agy.active');}setDialog(v=>v?.session.id===id?null:v);}
 const removal=useRef(remove);removal.current=remove;
 function select(session:AgySession){if(deleted.current.has(session.id))return;setFunctionsPanel(null);if(activeRef.current===session.id){setSidebar(false);setPanel('');return;}++epoch.current;activeRef.current=session.id;setActive(session.id);setArchived(!!session.archived);setSidebar(false);setPanel('');setError('');localStorage.setItem('pa.agy.active',session.id);}

 const refreshAccountCatalog=useCallback(async()=>{try{const v=await api<{accounts:AgyAccount[]}>('/agy/accounts');setAccounts(v.accounts||[]);await refreshStatus(true);}catch{}},[api,refreshStatus]);
 useEffect(()=>{if(auth!=='paired')return;void refreshAccountCatalog();let lastFocus=Date.now();const focus=()=>{if(document.visibilityState==='visible'&&Date.now()-lastFocus>=1000){lastFocus=Date.now();void refreshAccountCatalog();}};const timer=setInterval(focus,30000);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus);return()=>{clearInterval(timer);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus);};},[auth,refreshAccountCatalog]);
  const reload=useCallback((id:string)=>{
    const generation=epoch.current,version=snapshotVersion.current,key=id+':'+generation+':'+version;
    const existing=snapshotReads.current.get(key);if(existing)return existing;
    const request=(async()=>{
      const data=await api<AgySnapshot>(base+id+'/snapshot');
      if(generation!==epoch.current||version!==snapshotVersion.current||activeRef.current!==id)return;
      const replace=appliedVersion.current<version,current=snapRef.current;
      if(!replace&&current?.session.id===id&&data.cursor<current.cursor)return;
      appliedVersion.current=version;queued.current=queued.current.filter(e=>e.seq>data.cursor);
      viewCursor.current=queued.current.reduce((max,e)=>Math.max(max,e.seq),data.cursor);
      cursor.current=replace?data.cursor:Math.max(cursor.current,data.cursor);
      snapRef.current=data;setSnap(data);
      if(queued.current.length&&frame.current===null)frame.current=requestAnimationFrame(()=>flushPending.current());
      return data;
    })().finally(()=>{snapshotReads.current.delete(key);});
    snapshotReads.current.set(key,request);return request;
  },[api]);
 // A reload can precede the POST acknowledgement even though the server has
 // already durably accepted the operation. Resolve only that receipt; never
 // send again merely because the local outbox survived page navigation.
 useEffect(()=>{
  if(auth!=='paired'||!active||!outbox)return;let cancelled=false,checking=false;
  const id=active,operation=outbox.operation_id;
  async function checkOutbox(){if(cancelled||leaving.current||checking||sending.current.has(id)||document.visibilityState!=='visible')return;checking=true;try{
   const receipt=await api<any>(base+id+'/operations/'+operation);
   if(cancelled||activeRef.current!==id||receipt.state!=='done'||readOutbox(id)?.operation_id!==operation)return;
   const saved=readOutbox(id)!;localStorage.removeItem('pa.agy.outbox.'+id);attachmentState.clearSent(saved.attachments||[],id);
   const previousDraft=localStorage.getItem('pa.agy.draft.'+id);if(previousDraft?.trim()===saved.message)localStorage.removeItem('pa.agy.draft.'+id);
   setOutbox(v=>v?.operation_id===operation?null:v);setDraft(v=>v.trim()===saved.message?'':v);setNotice(v=>v.startsWith('上次发送回执待核对')?'':v);setBusy(v=>v==='send:'+id?'':v);
  }catch{}finally{checking=false;}}
  void checkOutbox();const timer=setInterval(()=>void checkOutbox(),1500);return()=>{cancelled=true;clearInterval(timer);};
 },[auth,active,outbox?.operation_id,api]);
 useEffect(()=>{
   const cancelFrame=()=>{if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null;};
   const generation=++epoch.current;++snapshotVersion.current;cursor.current=0;viewCursor.current=0;queued.current=[];cancelFrame();snapRef.current=null;setSnap(null);setConnection('connecting');bottom.current=true;setAtBottom(true);
   const saved=active?readOutbox(active):null;setOutbox(saved);setDraft(saved?.message||(active?localStorage.getItem('pa.agy.draft.'+active)||'':''));
   if(saved)setNotice('上次发送回执待核对。重试沿用原操作编号，不会重复派发。');
   if(auth!=='paired')return;
   let closed=false,refreshTimer:ReturnType<typeof setTimeout>|undefined;
   const valid=()=>!closed&&generation===epoch.current;
   const lists=()=>{clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>{if(valid())void refreshLists().catch(()=>{});},120);};
   const flush=()=>{
     frame.current=null;if(!queued.current.length||!valid()||snapRef.current?.session.id!==active)return;
     const events=queued.current.splice(0);
     setSnap(previous=>{if(!previous||previous.session.id!==active)return previous;let next=previous;
       for(const e of events){if(e.seq<=next.cursor)continue;for(const p of e.patches)next=applyAgyPatch(next,p);next={...next,cursor:e.seq};}
       snapRef.current=next;return next;
     });
   };
   flushPending.current=flush;
   const live=new LiveSync({
     online:()=>navigator.onLine,visible:()=>document.visibilityState==='visible',pollMs:10000,
     state:state=>{if(valid())setConnection(state);},
     readError:(error:any)=>{if(valid()&&error?.status===401)void recheck();},
     createStream:()=>new EventSource('/api/events?engine=agy&cursor='+cursor.current),
     checkpoint:value=>{cursor.current=Math.max(cursor.current,value);},
     reset:()=>{++snapshotVersion.current;cursor.current=0;viewCursor.current=0;cancelFrame();queued.current=[];},
     sync:async reason=>{
       if(!valid())return;cancelFrame();flush();
       const version=snapshotVersion.current;
       const syncLists=async()=>{if(reason==='poll')return;const data=await refreshLists();if(valid()&&version===snapshotVersion.current&&!active)cursor.current=Math.max(cursor.current,data.cursor||0);};
       const syncView=async()=>{if(!active)return;
         try {
           if(reason==='reset'||snapRef.current?.session.id!==active)await reload(active);
           else {const pulse=await api<AgyPulse>(base+active+'/pulse');if(valid()&&version===snapshotVersion.current&&agyNeedsReconcile(pulse,snapRef.current)){await reload(active);lists();}}
         } catch(e:any) {if(valid()&&[404,410].includes(e.status))removal.current(active);else throw e;}
       };
       await Promise.all([syncLists(),syncView()]);
     },
     update:event=>{
       if(!valid()||!Number.isSafeInteger(event.seq)||event.seq<=cursor.current)return;cursor.current=event.seq;
       if(event.type==='workspace_deleted'){for(const id of event.data.agySessionIds||[])removal.current(id);clearWorkspaceLocalState(localStorage,event.data);setWorkspaceAction(v=>v?.workspace.id===event.data.id?null:v);lists();}
       else if(event.type==='agy_accounts_changed'){void refreshAccountCatalog();window.dispatchEvent(new Event('pa-agy-accounts-changed'));}
       else if(event.type==='agy_session_deleted'){removal.current(event.data.id);lists();}
       else if(['agy_sessions_changed','workspaces_changed'].includes(event.type)){lists();if(event.data.id===active){if(event.data.historyChanged){++snapshotVersion.current;cancelFrame();queued.current=[];}void reload(active).catch(()=>{});}}
       if(event.type==='agy_chat'&&event.session_id===active&&event.seq>viewCursor.current){viewCursor.current=event.seq;queued.current.push({seq:event.seq,patches:event.data.patches});if(frame.current===null)frame.current=requestAnimationFrame(flush);}
     }
   });
   syncController.current=live;live.start();
   const unbind=bindLiveSync(live,()=>{cancelFrame();flush();});
   return()=>{closed=true;unbind();live.stop();if(syncController.current===live)syncController.current=null;clearTimeout(refreshTimer);cancelFrame();flushPending.current=()=>{};};
 },[auth,active,api,reload,refreshLists,refreshAccountCatalog]);
 useLayoutEffect(()=>{if(bottom.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[snap]);
 useLayoutEffect(()=>{if(textarea.current){textarea.current.style.height='auto';textarea.current.style.height=Math.min(textarea.current.scrollHeight,160)+'px';}},[draft]);
 function changeDraft(text:string){setDraft(text);if(active)localStorage.setItem('pa.agy.draft.'+active,text);}
 async function create(workspaceId?:string){const id=workspaceId||workspace?.id||workspaces[0]?.id;if(!id){setWorkspaceAdd(true);setPanel('workspace');return;}if(sending.current.has('create:'+id))return;sending.current.add('create:'+id);setError('');
  const sessionId=createIds.current.get(id)||crypto.randomUUID();createIds.current.set(id,sessionId);
  try{const session=await api<AgySession>('/agy-chat',{id:sessionId,workspace_id:id});createIds.current.delete(id);select(session);await refreshLists();}catch(e:any){setError(e.message);}finally{sending.current.delete('create:'+id);}}
 function functionSession(s:AgySession){setSessions(all=>all.map(previous=>previous.id===s.id?s:previous));if(activeRef.current===s.id)setSnap(previous=>previous&&previous.session.id===s.id?{...previous,session:s}:previous);}
 async function submit(e?:React.FormEvent){e?.preventDefault();if(historyPending){setHistorySelection({});return;}const id=activeRef.current,view=snapRef.current;if(!id||sending.current.has(id)||!view||view.session.id!==id)return;
  const saved=readOutbox(id),control=saved?null:parseAgyUiCommand(draft);
  if(control){
   if(attachmentState.attachments.length){setError('附件不能随原生命令发送，请输入普通消息；附件已保留。');return;}
   if(control.kind==='unsupported'){setError(control.message);return;}
   if(control.kind==='panel'){setFunctionsPanel(control.panel);changeDraft('');return;}
   if(control.kind==='history'){setHistorySelection({});changeDraft('');return;}
   setBusy('settings:'+id);setError('');try{
    const values=control.key==='mode'?{launch:{...(view.session.launch||defaultAgyLaunch()),mode:control.value==='default'?'':control.value}}:{[control.key]:control.value};
    const updated=await api<AgySession>(base+id,{revision:view.session.revision,...values},'PATCH');functionSession(updated);
    if(activeRef.current===id){changeDraft('');setNotice('原生会话设置已保存，没有提交模型任务。');}
   }catch(e:any){setError(e.message);}finally{setBusy(value=>value==='settings:'+id?'':value);}return;
  }
  if(historyPending||localStorage.getItem('pa.agy.history.pending.'+id)){setError('请先核对历史操作，再发送新消息。');setHistorySelection({});return;}
  if(view.session.archived)return;
  if(agyRunning(view.run?.state)){
   if(attachmentState.attachments.length){setError('当前任务仍在执行，附件保留在下一轮草稿；结束后再发送。');return;}
   const message=draft.trim();if(!message||pendingHere||sending.current.has('steer:'+id))return;const body={operation_id:crypto.randomUUID(),message};sending.current.add('steer:'+id);setBusy('steer:'+id);setError('');
   try{await api(base+id+'/steer',body);localStorage.removeItem('pa.agy.draft.'+id);if(activeRef.current===id){setDraft('');setNotice('已送入当前 Antigravity 任务，会在最近的原生调用边界应用。');await reload(id);}}catch(e:any){if(activeRef.current===id)setError(e.message);}finally{sending.current.delete('steer:'+id);setBusy(v=>v==='steer:'+id?'':v);}return;
  }
  if(!saved&&attachmentState.blocked()){setError('请等待附件上传完成，或重试／移除失败的附件。');return;}
  const body=saved||{operation_id:crypto.randomUUID(),message:inputMessage(draft,attachmentState.attachments.length>0),...(attachmentState.attachments.length?{attachments:attachmentState.attachments.map(a=>a.id)}:{})};if(!body.message)return;
  localStorage.setItem('pa.agy.outbox.'+id,JSON.stringify(body));setOutbox(body);sending.current.add(id);setBusy('send:'+id);setError('');
  try{await api(base+id+'/send',body);if(leaving.current)return;attachmentState.clearSent(body.attachments||[],id);localStorage.removeItem('pa.agy.outbox.'+id);localStorage.removeItem('pa.agy.draft.'+id);if(activeRef.current===id){setOutbox(null);setDraft('');setNotice('');await reload(id);}await refreshLists();}
  catch(e:any){if(leaving.current)return;if(activeRef.current===id)setError(e.message);try{const state=await api<any>(base+id+'/operations/'+body.operation_id);if(state.state==='done'){attachmentState.clearSent(body.attachments||[],id);localStorage.removeItem('pa.agy.outbox.'+id);localStorage.removeItem('pa.agy.draft.'+id);if(activeRef.current===id){setOutbox(null);setDraft('');await reload(id);}}else if(state.state==='not_started'&&e.status&&e.status<500){localStorage.removeItem('pa.agy.outbox.'+id);if(activeRef.current===id)setOutbox(null);}}catch{}}
  finally{sending.current.delete(id);setBusy(v=>v==='send:'+id?'':v);}
 }
 async function stop(){const id=activeRef.current;if(!id||sending.current.has('stop:'+id))return;sending.current.add('stop:'+id);setBusy('stop:'+id);setError('');try{await api(base+id+'/stop',{operation_id:crypto.randomUUID()});if(activeRef.current===id)await reload(id);await refreshLists();}catch(e:any){setError(e.message);}finally{sending.current.delete('stop:'+id);setBusy(v=>v==='stop:'+id?'':v);}}
 async function switchAccount(account_id:string|null){if(!current)return;setBusy('account:'+current.id);setError('');try{const v=await api<any>(base+current.id+'/account',{operation_id:crypto.randomUUID(),account_id});setNotice(v.pending?'账号将在当前任务安全结束后切换。':account_id?'已指定账号；后续任务使用该凭据。':'已恢复自动账号路由。');await reload(current.id);await refreshLists();}catch(e:any){setError(e.message);}finally{setBusy('');}}
 async function configure(values:Partial<Omit<AgySession,'archived'>>&{archived?:boolean;bypass_confirmed?:boolean},target=current){if(!target)return;const id=target.id;setBusy('settings:'+id);setError('');try{const s=await api<AgySession>(base+id,{revision:target.revision,...values},'PATCH');setSessions(v=>v.map(x=>x.id===id?s:x));if(activeRef.current===id)setSnap(v=>v&&v.session.id===id?{...v,session:s}:v);setPanel('');}catch(e:any){setError(e.message);}finally{setBusy(v=>v==='settings:'+id?'':v);}}
 function sessionAction(action:SessionAction,session:AgySession){if(action==='rename'||action==='delete')setDialog({kind:action,session});else if(action==='archive'||action==='restore')void configure({archived:action==='archive'},session);}
 async function older(){if(!snap?.messages.length)return;const id=active,first=snap.messages[0],beforeHeight=scroll.current?.scrollHeight||0;try{const result=await api<any>(base+id+'/messages?before='+first.at+'&before_id='+encodeURIComponent(first.id));if(activeRef.current!==id)return;setSnap(s=>s?{...s,hasMore:result.hasMore,messages:[...result.messages.filter((m:any)=>!s.messages.some(x=>x.id===m.id)),...s.messages]}:s);requestAnimationFrame(()=>{if(scroll.current)scroll.current.scrollTop+=scroll.current.scrollHeight-beforeHeight;});}catch(e:any){setError(e.message);}}
 const activity=(s:AgySession)=>{const run=runs.find(r=>r.session_id===s.id);return run?{label:run.state==='waiting'?'等待确认':'正在执行',tone:run.state==='waiting'?'attention':'working',state:run.state}:null;};
 if(auth==='loading')return <div className="loading-page">正在打开 Antigravity…</div>;
 if(auth==='unreachable')return <div className="loading-page"><p>{bootError}</p><button className="outline" onClick={()=>void boot()}>重新连接</button></div>;
 if(auth==='unpaired')return <PairScreen api={api} onPaired={()=>void boot()} initialError={bootError}/>;
 return <div className={'cc-app agy-app chat-shell'+(sidebar?' cc-sidebar-open sidebar-open':'')+(collapsed?' cc-sidebar-collapsed sidebar-collapsed':'')}>
  {sidebar&&<button className="cc-backdrop sidebar-backdrop" aria-label="关闭 Antigravity 会话列表" onClick={()=>setSidebar(false)}/>}
  <AppSidebar engine="agy" open={sidebar} collapsed={collapsed} onClose={()=>setSidebar(false)} onNew={()=>{setWorkspaceAdd(false);setPanel('workspace');}} query={query} onQuery={setQuery} archived={archived} onArchived={value=>{setQuery('');setArchived(value);}} counts={catalog.counts} onAddWorkspace={()=>{setWorkspaceAdd(true);setPanel('workspace');}} connected={connected} onSettings={()=>{setSettingsTab('engine');setPanel('settings');}}>
   <WorkspaceSessionTree engine="agy" groups={catalog.groups} active={active} query={query} archived={archived} activity={activity} onCreate={id=>void create(id)} onManage={setWorkspaceAction} renderSession={s=><SidebarRow id={s.id} title={s.title} selected={active===s.id} activity={activity(s)} onSelect={()=>select(s)}><SessionMenu session={s} running={!!activity(s)} onAction={sessionAction}/></SidebarRow>}/>
  </AppSidebar>
  <main className="cc-main"><header className="cc-header"><button className="cc-mobile cc-icon" aria-label="打开 Antigravity 会话列表" onClick={()=>setSidebar(true)}><Menu size={21}/></button><button className="cc-desktop cc-icon" aria-label="收起或展开会话列表" onClick={()=>{setCollapsed(v=>!v);localStorage.setItem('pa.sidebarCollapsed',collapsed?'0':'1');}}><Menu size={19}/></button><div className="cc-title"><button onClick={()=>current&&setDialog({kind:'rename',session:current})}><span className="cc-title-text">{current?.title||'Antigravity'}</span><ChevronDown size={13}/></button><span className="header-engine-badge" aria-hidden="true"><EngineMark engine="agy" size={15}/></span><span className="workspace-context" title={workspace?.path}>{workspace?.name||'选择侧边栏中的会话'}</span></div><ConnectionStatus state={connection} onRetry={()=>syncController.current?.resume()}/>{current&&<button className="cc-icon" aria-label="Antigravity 对话历史" disabled={running||background>0||pendingHere||!!outbox||!!current.archived} onClick={()=>setHistorySelection({})}><History size={18}/></button>}<AppearanceButton className="cc-icon topbar-theme-button" label="外观配色" iconSize={18}/><button className="cc-icon" aria-label="Antigravity 设置" onClick={()=>{setSettingsTab('engine');setPanel('settings');}}><Settings2 size={19}/></button>{current&&<SessionMenu header session={current} running={running||background>0} onAction={sessionAction}/>}</header>
   {historyPending&&<div className="agy-history-pending" role="status"><span>有一项历史操作等待核对</span><button className="text-button" onClick={()=>setHistorySelection({})}>核对原操作</button></div>}
   {notice&&<div className="cc-banner cc-notice" role="status"><span>{notice}</span><button aria-label="关闭操作提示" onClick={()=>setNotice('')}><X size={16}/></button></div>}
   {error&&<div className="cc-banner" role="alert"><span>{error}</span><button aria-label="关闭错误提示" onClick={()=>setError('')}><X size={16}/></button></div>}
   {status&&!status.protocolReady&&<div className="cc-banner" role="status">{status.reason||'原生程序暂不可用'}</div>}
   {current?.permission_mode==='bypass'&&<div className="cc-mode-notice" role="status">本会话已开启自动执行<button disabled={running} onClick={()=>void configure({permission_mode:'native'})}>恢复原生权限</button></div>}
   {current?.permission_mode==='confirm'&&<div className="cc-mode-notice" role="status">手机逐项确认；操作仍须满足 agy 原生权限规则。</div>}
   <div className="cc-scroll" ref={scroll} onScroll={()=>{const el=scroll.current!;bottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;setAtBottom(bottom.current);}}><div className="cc-conversation">
    {!active?<section className="cc-welcome"><div className="engine-welcome-badge"><EngineMark engine="agy" size={26}/></div><h1>交给 Antigravity。</h1><p>Mac 原生执行，跨端随时继续。<br/>会话与 Pi、Claude 独立，项目目录共用。</p><button className="cc-primary" onClick={()=>void create()}><Plus size={16}/>开始对话</button></section>:!snap?<div className="cc-loading"><LoaderCircle className="spin"/>正在读取会话…</div>:<>
     {!!snap.session.archived&&<div className="cc-archive-notice"><span>已归档 · 历史保留</span><button className="cc-secondary" onClick={()=>void configure({archived:false})}>恢复并继续</button></div>}
     {snap.hasMore&&<button className="cc-load-more" onClick={()=>void older()}>加载更早的记录</button>}
     {!snap.messages.length&&<section className="cc-welcome"><div className="engine-welcome-badge"><EngineMark engine="agy" size={26}/></div><h1>从这里开始。</h1><p>使用 Mac 上的 agy 原生登录或原生 Gemini 配置。<br/>首次使用请先完成一次登录。</p></section>}
     <AgyBranchControls versions={historyVersions} disabled={running||background>0||pendingHere||!!outbox||!!snap.session.archived} onSelect={versionId=>setHistorySelection({versionId})}/>
     <ClaudeMessages engine="agy" hiddenInputs={snap.metadata.hiddenInputs} messages={snap.messages} run={snap.run} sessionId={active} onRewind={messageId=>setHistorySelection({messageId})} onEdit={messageId=>setHistorySelection({messageId,edit:true})} onRegenerate={messageId=>setHistorySelection({messageId,regenerate:true})} disabled={running||background>0||pendingHere||!!outbox||!!snap.session.archived||historyPending}/>
     {snap.approvals.filter(a=>a.state==='pending').map(a=><Approval key={a.id} approval={a} api={api}/>)}
     {snap.run?.error&&<div className="cc-run-error"><strong>{agyRunErrorTitle(snap.run)}</strong><p>{snap.run.error}</p>{/invalid model selection/.test(snap.run.error)&&<button className="outline" onClick={()=>{const m=snap.messages.findLast(m=>m.role==='user'&&m.runId===snap.run?.id);if(m){changeDraft(m.blocks.filter(b=>b.type==='text').map(b=>b.text||'').join('\n'));setNotice('原消息已放回输入框。确认后再发送，不会再次回退或自动执行。');textarea.current?.focus();}}}>把原消息放回输入框</button>}<small>已保留回答与已执行的操作，没有自动重发原请求。</small></div>}
     {snap.run&&!running&&<RunFinish run={snap.run} background={background} onRecords={()=>setPanel('records')}/>}
    </>}
   </div></div>
   {!atBottom&&<button className="cc-jump" aria-label="回到最新消息" onClick={()=>{bottom.current=true;scroll.current?.scrollTo({top:scroll.current.scrollHeight,behavior:'smooth'});}}><ArrowDown size={17}/></button>}
   {active&&<footer className="cc-composer-wrap"><ClaudeRunStatus run={snap?.run||null} connected={connected} background={background} archived={!!current?.archived} showStartupPhase/><AgyAttachments session={active} items={attachmentState.attachments} disabled={attachmentDisabled} onRemove={attachmentState.remove} onRetry={attachmentState.retry} preview={attachmentState.preview} running={running||background>0}/><form className={'cc-composer'+(dragging?' agy-dragging':'')} onSubmit={e=>void submit(e)} onDragOver={e=>{if([...e.dataTransfer.types].includes('Files')){e.preventDefault();if(!attachmentDisabled)setDragging(true);}}} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDragging(false);}} onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();setDragging(false);void attachmentState.upload(e.dataTransfer.files);}}}>
    <textarea ref={textarea} rows={1} aria-label="发送给 Antigravity 的消息" placeholder={current?.archived?'恢复归档后继续':running?'可补充要求，送入当前任务…':'交给 Antigravity 做点什么…'} value={draft} onChange={e=>changeDraft(e.target.value)} disabled={!!current?.archived} readOnly={!!outbox||busy==='send:'+active} onPaste={e=>{const images=clipboardImages(e.clipboardData);if(images.length){e.preventDefault();if(attachmentDisabled){setError('发送或历史操作尚未确认，暂不能添加图片；当前草稿保留。');return;}const text=e.clipboardData.getData('text/plain');if(text)changeDraft((draft?draft+'\n':'')+text);void attachmentState.upload(images);}}} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&matchMedia('(min-width:701px)').matches){e.preventDefault();void submit();}}}/>
    <div className="cc-composer-bottom"><button type="button" className="cc-icon cc-function-button" aria-label="Antigravity 功能" onClick={()=>setFunctionsPanel('commands')}><Settings2 size={17}/><span>功能</span></button><AgyAttachmentPicker disabled={attachmentDisabled} onFiles={files=>void attachmentState.upload(files)}/><span/>{running||background>0?(draft.trim()&&!attachmentState.attachments.length&&!pendingHere?<button className="cc-send" type="submit" aria-label="把新指令送入当前 Antigravity 任务" disabled={busy==='steer:'+active||!connected}>{busy==='steer:'+active?<LoaderCircle className="spin" size={18}/>:<ArrowUp size={20}/>}</button>:<button type="button" className="cc-send is-stop" aria-label="停止 Antigravity 当前任务" disabled={busy==='stop:'+active} onClick={()=>void stop()}>{busy==='stop:'+active?<LoaderCircle className="spin" size={18}/>:<Square size={16} fill="currentColor"/>}</button>):<button className="cc-send" type="submit" aria-label={outbox?'重试 Antigravity 发送':'发送 Antigravity 消息'} disabled={(!draft.trim()&&!attachmentState.attachments.length)||(!outbox&&attachmentState.blocked())||historyPending||pendingHere||!!current?.archived||!snap||!connected||status?.protocolReady===false}>{busy==='send:'+active?<LoaderCircle className="spin" size={18}/>:<ArrowUp size={20}/>}</button>}</div>
   </form><ComposerSelectors columns={4} className="cc-selectors">
    <InlineSelect label="Antigravity 账号" display={manualAccount?(accounts.find(a=>a.id===current?.account_id)?.label||'指定账号'):'自动路由'} value={manualAccount?current?.account_id||'':''} disabled={pendingHere||!!current?.archived||busy==='account:'+active} onChange={e=>void switchAccount(e.target.value||null)}><option value="">自动路由（按模型选账号）</option>{accounts.map(a=><option key={a.id} value={a.id} disabled={!a.enabled||a.state!=='ready'}>{a.label}{a.tier?' · '+a.tier:''}{!a.enabled?' · 已停用':a.state!=='ready'?' · 暂不可用':''}</option>)}</InlineSelect>
    <InlineSelect label="Antigravity 模型" display={selectedModel?.label||current?.model||'由 agy 决定'} disabled={running||pendingHere||!!current?.archived} value={current?.model||''} onChange={e=>{if(e.target.value==='__custom'){setModel(current?.model||'');setPanel('model');}else void configure({model:e.target.value});}}><option value="">由 agy 决定（未指定型号）</option>{current?.model&&!availableModels.some(m=>m.value===current.model)&&<option value={current.model}>{current.model} · 已保存，待核对</option>}{availableModels.map(m=><option key={m.value} value={m.value} disabled={m.availableAccounts===0}>{m.label||m.value}{m.availableAccounts!==undefined?' · '+m.availableAccounts+' 个账号可用':''}</option>)}{accounts.length>0&&!availableModels.length&&<option disabled>正在同步账号模型，可在账号页查看检查状态</option>}<option value="__custom">手动填写模型编号…</option></InlineSelect>
    <AgyEffortSelect api={api} session={current} disabled={running||background>0||pendingHere||!!current?.archived} onChange={effort=>void configure({effort})}/>
    <InlineSelect label="Antigravity 执行权限" display={agyPermissionLabels[current?.permission_mode||'native']} value={current?.permission_mode||'native'} disabled={running||pendingHere||!!current?.archived} onChange={e=>{if(e.target.value==='bypass')setPanel('bypass');else void configure({permission_mode:e.target.value as AgyPermission});}}>{Object.entries(agyPermissionLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</InlineSelect>
   </ComposerSelectors></footer>}
  </main>
  {panel==='workspace'&&<WorkspaceDialog key={workspaceAdd?'add':'create'} initialAdd={workspaceAdd} api={api} workspaces={workspaces} currentId={workspace?.id} onChoose={id=>void create(id)} onAdded={()=>void refreshLists()} onClose={()=>setPanel('')}/>}
  {panel==='settings'&&<Modal title="Antigravity 原生引擎" onClose={()=>setPanel('')} className="cc-dialog engine-settings-dialog agy-settings"><nav className="settings-tabs" aria-label="Antigravity 设置分类">{([['engine','原生引擎'],['appearance','外观']] as const).map(([value,label])=><button type="button" id={'agy-settings-'+value+'-tab'} aria-pressed={settingsTab===value} aria-controls={'agy-settings-'+value} className={settingsTab===value?'active':''} key={value} onClick={()=>setSettingsTab(value)}>{label}</button>)}</nav><section id="agy-settings-engine" aria-labelledby="agy-settings-engine-tab" className="settings-panel" hidden={settingsTab!=='engine'}><p><strong>{status?.installed?'agy '+(status.version||''):'正在检测原生程序'}</strong><span className="cc-muted"> · {status?.protocolReady?'结构化流协议可用':'等待原生程序'}</span></p><p>使用 Mac 的 agy 原生账户或原生 Gemini 配置。不会继承 Pi、Claude 的上游。</p>{current&&<button className="outline" onClick={()=>{setPanel('');setFunctionsPanel('commands');}}>打开完整功能面板</button>}<p>登录、账号状态与模型目录都在“功能 → 账号”管理。自动路由展示账号池的模型并集；手动指定账号后只展示该账号支持的模型。</p><p>“由 agy 决定”表示没有指定型号，沿用原生默认配置，不是自动挑选最强模型。选择具体名称即可固定型号。</p><button className="outline" onClick={()=>void refreshStatus()}>重新检测程序与模型</button><div className="agy-capabilities"><p><strong>可用</strong> 原生续聊、图片与文件附件、粘贴／拖拽／手机选图、消息回退、修改后重发、历史分支、流式正文、折叠工具、会话管理和断线恢复。</p><p><strong>权限</strong> 手机确认只追加一次确认，不替代 agy 原生权限。自动执行须在会话中明确开启。</p><p><strong>当前边界</strong> 仅明确接入的 /rewind、/undo 等命令可用；图片通过已验证的原生 Hook 媒体通道载入；其他附件作为本地文件供原生工具读取。并非所有文件格式都能被模型直接理解。删除应用会话时保留 agy 原生历史。</p></div>{active&&<a className="outline export-link" href={'/api'+base+active+'/transcript'} download><Download size={16}/>导出应用会话记录</a>}</section><section id="agy-settings-appearance" aria-labelledby="agy-settings-appearance-tab" className="settings-panel" hidden={settingsTab!=='appearance'}><AppearanceSettings/></section></Modal>}
  {panel==='model'&&<Modal title="Antigravity 模型" onClose={()=>setPanel('')} className="cc-dialog"><form onSubmit={e=>{e.preventDefault();void configure({model:model.trim()});}}><label>原生模型编号<input aria-label="Antigravity 自定义模型编号" value={model} onChange={e=>setModel(e.target.value)} maxLength={200} placeholder="填写 agy 支持的模型编号"/></label><p>留空表示不指定型号，由 agy 原生配置决定；选择具体模型更直观，下一轮任务生效。</p><button className="primary" disabled={pendingHere}>保存模型</button></form></Modal>}
  {panel==='bypass'&&<Modal title="开启本会话自动执行？" onClose={()=>setPanel('')} className="cc-dialog"><p>允许 agy 自动执行本会话提出的文件和命令操作，不再逐项等待原生权限确认。此设置只作用于当前会话，不修改 Pi、Claude 或其他 agy 会话。</p><div className="modal-actions"><button className="outline" onClick={()=>setPanel('')}>取消</button><button className="primary" disabled={pendingHere} onClick={()=>void configure({permission_mode:'bypass',bypass_confirmed:true})}>确认启用自动执行</button></div></Modal>}
  {panel==='records'&&snap&&<Modal title="本轮执行记录" onClose={()=>setPanel('')} className="cc-dialog"><p>原生状态：{snap.run?.native_status||'尚未返回'}</p><p>原生会话：<code>{snap.session.native_id||'尚未建立'}</code></p>{snap.metadata.lastResultEvidence?.runId===snap.run?.id&&<p>本轮回执核对：{agyResultEvidenceLabel(snap.metadata.lastResultEvidence?.decision)}</p>}<pre>{JSON.stringify(snap.run?.usage?JSON.parse(snap.run.usage):{},null,2)}</pre><p>{snap.metadata.lastResultEvidence?.usageScope==='current-root-steps'?'用量仅统计本轮原生主会话步骤，不重复计算旧历史；子代理独立用量不包含在此项中。':'用量为当前轮与前一轮的原生计数差值；原生累计用量单独保留。'}耗时按本轮起止时间记录。</p>{background>0&&<button className="outline" onClick={()=>void stop()}>停止此会话的原生执行器</button>}</Modal>}
  {historySelection&&current&&<AgyHistoryDialog key={current.id+JSON.stringify(historySelection)} session={current} selection={historySelection} api={api} onClose={()=>{setHistorySelection(null);setHistoryPending(!!localStorage.getItem('pa.agy.history.pending.'+current.id)||!!localStorage.getItem('pa.agy.nativeUndo.pending.'+current.id)||!!snap?.metadata.nativeUndoPending);}} onChanged={(restoredDraft,note,restoredAttachments)=>{const id=current.id;setHistorySelection(null);setHistoryPending(false);if(activeRef.current===id){if(restoredDraft!==undefined)changeDraft(restoredDraft);if(restoredAttachments)attachmentState.restore(restoredAttachments,id);setNotice(note||'原生历史操作已完成，回退前备份已保留。');void reload(id);textarea.current?.focus();}void refreshLists();}}/>}
  {functionsPanel&&current&&<AgyFunctions key={current.id+':'+functionsPanel} api={api} session={current} snapshot={snap} status={status} initialPanel={functionsPanel} onClose={()=>setFunctionsPanel(null)} onSession={functionSession} onDraft={text=>{changeDraft((draft.trim()?draft.trim()+'\n\n':'')+text);setNotice('内容已加入输入框草稿，尚未执行。');}} onStop={()=>void stop()}/>}
  {dialog&&<SessionDialog key={dialog.kind+dialog.session.id} {...dialog} api={api} onClose={()=>setDialog(null)} onChanged={s=>{setDialog(null);setSessions(v=>v.map(x=>x.id===s.id?s:x));if(activeRef.current===s.id)setSnap(v=>v?{...v,session:s}:v);void refreshLists();}} onDeleted={id=>{remove(id);setNotice('应用会话已删除，Mac 项目文件和 agy 原生历史保留。');void refreshLists();}}/>}
  {workspaceAction&&<WorkspaceActionDialog key={workspaceAction.kind+workspaceAction.workspace.id} selection={workspaceAction} api={api} onClose={()=>setWorkspaceAction(null)} onRenamed={()=>{setWorkspaceAction(null);void refreshLists();}} onDeleted={result=>{for(const id of result.agySessionIds||[])remove(id);clearWorkspaceLocalState(localStorage,result);setWorkspaceAction(null);void refreshLists();}}/>}
 </div>;
}
