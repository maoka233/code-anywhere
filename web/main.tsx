import {WorkspaceActionDialog} from './WorkspaceActions.js';
import type {WorkspaceSelection} from '../shared/workspace-actions.js';
import {clearWorkspaceLocalState,type RemovedWorkspace} from './workspace-client.js';
import React, { useState, useEffect, useRef, useCallback, useLayoutEffect, memo } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Plus, Search, Menu, X, ArrowUp, Square, ChevronDown, ChevronRight, Folder, FolderOpen, Settings, Settings2, Monitor, Paperclip, Check, CheckCheck, LoaderCircle, AlertCircle, FileText, Download, Copy, Archive, Pencil, ExternalLink, ArrowDown, Terminal, GitCompare, Wifi, WifiOff, Smartphone, RotateCw, LogOut, ShieldCheck, Clock, MoreHorizontal } from 'lucide-react';
import type { Session, Workspace, Run, Snapshot, NativeMessage, WireEvent, ModelChoice, Projection, UiRequest, Attachment } from '../shared/types.js';
import { activeStates } from '../shared/types.js';
import { applyEvent, textOf } from '../shared/projection.js';
import { messageContent } from '../shared/message-content.js';
import { MessageStatus } from './MessageStatus.js';
import {CompactionNotice} from './CompactionNotice.js';
import {ImageThumbnail,MessageImages} from './ImageAttachments.js';
import {isImageMime,supportsImageInput,inputMessage} from '../shared/image-input.js';
import {clipboardImages} from './clipboard-images.js';
import { parsePairingCode } from '../shared/pairing.js';
import { LiveSync, bindLiveSync, acceptSnapshot } from './live-sync.js';
import {useConnectionAuth} from './connection-auth.js';
import {piNeedsReconcile,type PiPulse} from '../shared/pi-live-sync.js';
import { ProviderSettings } from './ProviderSettings.js';
import { thinkingDescription } from '../shared/model-settings.js';
import { SessionMenu, SessionActionDialog, type SessionDialogSelection } from './SessionActions.js';
import type {SessionAction} from '../shared/session-actions.js';
import { clearSessionLocalState } from './session-client.js';
import './style.css';
import './surface.css';
import './appearance.css';
import {AppearanceSettings,AppearanceButton} from './AppearanceSettings.js';
import {PairScreen} from './PairScreen.js';
import {ConversationModelControls} from './ConversationModelControls.js';
import {chooseProvider,providerModels,type ModelRoute} from '../shared/route-selection.js';
import {Conversation} from './Conversation.js';
import {ExecutionStatus} from './ExecutionStatus.js';
import {RunFinish} from './RunFinish.js';
import {runDuration as duration} from '../shared/run-duration.js';
import './native-ui.css';
import {BrandMark} from './BrandMark.js';
import {InlineSelect} from './InlineSelect.js';
import {SessionList} from './SessionList.js';
import {sidebarSessions} from '../shared/sidebar-sessions.js';
import {ComposerAction} from './ComposerAction.js';
import {WorkspaceDialog} from './WorkspaceDialog.js';


class ApiError extends Error {constructor(public status:number,message:string,public code?:string,public publicOrigin?:string){super(message);}}
async function api<T=any>(path:string,body?:unknown,method?:string):Promise<T>{
  const verb=method||(body===undefined?'GET':'POST'),timeout=verb==='GET'?(path.endsWith('/models')?40000:path==='/me'||path.endsWith('/pulse')?10000:25000):25000;
  const response=await fetch('/api'+path,{method:verb,headers:body instanceof FormData?{}:body!==undefined?{'Content-Type':'application/json'}:{},body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin',signal:AbortSignal.timeout(timeout)});
  const data=await response.json();if(!response.ok)throw new ApiError(response.status,data.error||'请求失败',data.code,data.publicOrigin);return data;
}
const stateText:Record<string,string>={queued:'等待执行',starting:'正在准备',running:'正在执行',retrying:'上游重试',waiting_for_user:'等待确认',cancelling:'正在停止',completed:'已完成',failed:'执行失败',cancelled:'已停止',interrupted:'执行中断'};
const levelText:Record<string,string>={off:'关闭推理',minimal:'极低推理',low:'低推理',medium:'中等推理',high:'高推理',xhigh:'极高推理',max:'最大推理'};
const size=(n:number)=>n>1024*1024?(n/1024/1024).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
function useClock(){const [,set]=useState(0);useEffect(()=>{const t=setInterval(()=>set(x=>x+1),1000);return()=>clearInterval(t);},[]);}
function PiMark({large=false}:{large?:boolean}){return <BrandMark large={large}/>;}
import {Modal} from './Modal.js';
import {SettingsDialog} from './SettingsDialog.js';
import { RevisionDialog, type RevisionSelection } from './RevisionDialog.js';
import './app-surfaces.css';
import {AppSidebar} from './AppSidebar.js';
import {ConnectionStatus} from './ConnectionStatus.js';
import {useChatViewport} from './useChatViewport.js';
import './chat-layout.css';
import './workspace-tree.css';
import {EngineMark} from './EngineMarks.js';
import './ui-polish.css';
import './connection-status.css';
function Interaction({request,onSend}:{request:UiRequest;onSend:(b:any)=>Promise<any>}){
  const [value,setValue]=useState(request.prefill||''),[busy,setBusy]=useState(false);useClock();const expired=request.expires_at!==null&&request.expires_at<Date.now();
  async function send(body:any){setBusy(true);try{await onSend({type:'ui_response',request_id:request.id,...body});}catch{/* Error already displayed by the shared control handler. */}finally{setBusy(false);}}
  return <section className="interaction"><div className="row"><span className="dot amber"/><strong>{request.title||'Pi 需要你的确认'}</strong></div>{request.message&&<p>{request.message}</p>}{expired?<p className="subtle">这个请求已过期</p>:<><div className="interaction-controls">{request.method==='select'?request.options?.map(o=><button className="outline" disabled={busy} onClick={()=>void send({value:o})} key={o}>{o}</button>):request.method==='confirm'?<><button className="primary" disabled={busy} onClick={()=>void send({confirmed:true})}>确认</button><button className="outline" disabled={busy} onClick={()=>void send({confirmed:false})}>拒绝</button></>:<><textarea placeholder={request.placeholder} value={value} onChange={e=>setValue(e.target.value)}/><button className="primary" disabled={busy} onClick={()=>void send({value})}>提交</button></>}</div><button className="text-button" disabled={busy} onClick={()=>void send({cancelled:true})}>取消</button></>}</section>;
}
function App(){
  useChatViewport();
  const [workspaceDialogAdd,setWorkspaceDialogAdd]=useState(false),workspaceCreateBusy=useRef(false);
  function showWorkspaceDialog(add=false){setWorkspaceDialogAdd(add);setWorkspaceDialog(true);}
  const [workspaceAction,setWorkspaceAction]=useState<WorkspaceSelection|null>(null);
  const deletedWorkspaces=useRef(new Set<string>()),workspaceRemoval=useRef<(value:RemovedWorkspace)=>void>(()=>{});
  const {auth,boot,bootError,recheck}=useConnectionAuth(api);
  const [workspaces,setWorkspaces]=useState<Workspace[]>([]),[sessions,setSessions]=useState<Session[]>([]),[runs,setRuns]=useState<Run[]>([]);
  const [active,setActive]=useState(localStorage.getItem('pa.active')||''),[snap,setSnap]=useState<Snapshot|null>(null);
  const activeRef=useRef(active),snapshotRef=useRef(snap);activeRef.current=active;snapshotRef.current=snap;
  const [connection,setConnection]=useState<'online'|'connecting'|'offline'>('connecting');
  const [lastSyncedAt,setLastSyncedAt]=useState(Date.now());
  const snapshotEpoch=useRef(0),appliedEpoch=useRef(0),syncController=useRef<LiveSync|null>(null),snapshotReads=useRef(new Map<string,Promise<Snapshot|undefined>>()),flushPending=useRef<()=>void>(()=>{});
  const [sidebar,setSidebar]=useState(false),[query,setQuery]=useState(''),[showArchived,setArchivedState]=useState(false);
  const [desktopCollapsed,setDesktopCollapsed]=useState(()=>localStorage.getItem('pa.sidebarCollapsed')==='1'),[compactViewport,setCompactViewport]=useState(()=>matchMedia('(max-width:700px)').matches);
  const composerRef=useRef<HTMLDivElement>(null),historyAnchor=useRef<{height:number;top:number}|null>(null);
  useEffect(()=>{const media=matchMedia('(max-width:700px)'),update=()=>setCompactViewport(media.matches);media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
  function toggleDesktopSidebar(){setDesktopCollapsed(v=>{localStorage.setItem('pa.sidebarCollapsed',v?'0':'1');return !v;});}
  const archivedMode=useRef(false);function setShowArchived(value:boolean){archivedMode.current=value;setArchivedState(value);}
  const [sessionCatalog,setSessionCatalog]=useState<Session[]>([]),[revision,setRevision]=useState<RevisionSelection|null>(null);
  const listReadEpoch=useRef(0);
  const [versionBusy,setVersionBusy]=useState(false),versionSwitch=useRef<{sessionId:string;body:any}|null>(null);
  const [drawer,setDrawer]=useState<''|'results'|'changes'|'logs'>(''),[settings,setSettings]=useState(false),[workspaceDialog,setWorkspaceDialog]=useState(false),[sessionDialog,setSessionDialog]=useState<SessionDialogSelection|null>(null);
  const [models,setModels]=useState<ModelChoice[]>([]),[levels,setLevels]=useState<string[]>(['off']),[modelBusy,setModelBusy]=useState(false),[modelsLoadedFor,setModelsLoadedFor]=useState('');
  type RouteDraft={id:string;provider:string;base:ModelRoute};
  const [routeDraft,setRouteDraft]=useState<RouteDraft|null>(null),routeDraftRef=useRef<RouteDraft|null>(null);
  const [switchingSession,setSwitchingSession]=useState(''),[modelSyncNeeded,setModelSyncNeeded]=useState('');
  const modelSwitchRef=useRef(''),modelReadEpoch=useRef(0);
  function clearRouteDraft(){routeDraftRef.current=null;setRouteDraft(null);}
  const [draft,setDraft]=useState(''),[attachments,setAttachments]=useState<{id:string;name:string;size:number;mime?:string}[]>([]),[uploading,setUploading]=useState(false),[sending,setSending]=useState(false),[mode,setMode]=useState<'steer'|'follow_up'>('steer');
  const [toast,setToast]=useState(''),[sendError,setSendError]=useState(''),[visibleCount,setVisibleCount]=useState(100),[atBottom,setAtBottom]=useState(true);
  const uploadLock=useRef(false),stopRequestRef=useRef('');
  const sendLock=useRef(false),scrollRef=useRef<HTMLDivElement>(null),inputRef=useRef<HTMLTextAreaElement>(null),fileRef=useRef<HTMLInputElement>(null),bottomRef=useRef(true),cursor=useRef(0),esRef=useRef<EventSource|null>(null),scrollPositions=useRef<Record<string,number>>({}),frameRef=useRef(0),pending=useRef<WireEvent[]>([]);
  const outbox=useRef<any>(null),deletedIds=useRef(new Set<string>()),removalHandler=useRef<(id:string)=>Promise<void>>(async()=>{}),recoveringSelection=useRef(false);
  const running=!!snap?.run&&activeStates.includes(snap.run.state);
  const pendingProvider=routeDraft?.id===active&&routeDraft.base.provider===snap?.session.provider&&routeDraft.base.model===snap?.session.model?routeDraft.provider:undefined;
  const switching=switchingSession===active&&!!active;
  const routeNeedsSync=modelSyncNeeded===active&&!!active;
  const routeViewReady=!!snap&&snap.session.id===active;
  const selectedModel=models.find(m=>m.provider===snap?.session.provider&&m.id===snap?.session.model);
  const routeUnavailable=routeViewReady&&modelsLoadedFor===active&&!modelBusy&&!running&&!snap?.session.archived&&!selectedModel;
  const hasImageAttachments=attachments.some(a=>isImageMime(a.mime));
  const imageBlocksSend=hasImageAttachments&&!!selectedModel&&!supportsImageInput(selectedModel);
  const routeBlocksSend=!routeViewReady||!!pendingProvider||switching||routeNeedsSync||routeUnavailable||(!running&&modelBusy);
  useEffect(()=>{if(routeDraft&&!pendingProvider)clearRouteDraft();},[active,snap?.session.provider,snap?.session.model]);
  const currentWorkspace=(snap?.session.id===active?snap.workspace:workspaces.find(w=>w.id===sessionCatalog.find(s=>s.id===active)?.workspace_id))||workspaces[0];
  const notify=useCallback((message:string)=>{setToast(message);},[]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),4500);return()=>clearTimeout(timer);},[toast]);

  const refreshLists=useCallback(async()=>{
    const ticket=++listReadEpoch.current;
    // The legacy API count is global. Read both lists so either tab can be
    // grouped locally with the same global search predicate as their rows.
    const [ws,recent,archive]=await Promise.all([api<Workspace[]>('/workspaces'),api<{sessions:Session[];runs:Run[]}>('/sessions'),api<{sessions:Session[];runs:Run[]}>('/sessions?archived=true')]);
    const data=showArchived?archive:recent;
    data.sessions=data.sessions.filter(s=>!deletedIds.current.has(s.id)&&!deletedWorkspaces.current.has(s.workspace_id));
    const catalog=[...recent.sessions,...archive.sessions].filter(s=>!deletedIds.current.has(s.id)&&!deletedWorkspaces.current.has(s.workspace_id)),spaces=ws.filter(w=>!deletedWorkspaces.current.has(w.id));
    if(ticket===listReadEpoch.current&&archivedMode.current===showArchived){setWorkspaces(spaces);setSessions(data.sessions);setRuns(data.runs);setSessionCatalog(catalog);}
    return {ws:spaces,...data,catalog};
  },[showArchived]);
  const refreshSnapshot=useCallback((id:string)=>{
    const epoch=snapshotEpoch.current,key=id+':'+epoch;
    const existing=snapshotReads.current.get(key);if(existing)return existing;
    const request=(async()=>{let data:Snapshot;try{data=await api<Snapshot>(`/sessions/${id}/snapshot`);}catch(e:any){if(e.status===404||e.status===410){void removalHandler.current(id);return;}throw e;}
      if(activeRef.current===id&&!deletedIds.current.has(id)&&snapshotEpoch.current===epoch){
        const replace=appliedEpoch.current<epoch;appliedEpoch.current=epoch;
        snapshotRef.current=replace?data:acceptSnapshot(snapshotRef.current,data);
        setSnap(previous=>{const next=replace?data:acceptSnapshot(previous,data);snapshotRef.current=next;return next;});
        cursor.current=replace?data.cursor:Math.max(cursor.current,data.cursor);setLastSyncedAt(Date.now());
        if(pending.current.length&&!frameRef.current)frameRef.current=requestAnimationFrame(()=>flushPending.current());
      }return data;
    })().finally(()=>{snapshotReads.current.delete(key);});
    snapshotReads.current.set(key,request);return request;
  },[]);
  const refreshModels=useCallback(async(id:string)=>{const ticket=++modelReadEpoch.current;if(activeRef.current===id)setModelBusy(true);try{const result=await api(`/sessions/${id}/models`);if(activeRef.current===id&&ticket===modelReadEpoch.current){setModels(result.models);setLevels(result.levels);setModelsLoadedFor(id);setModelSyncNeeded(previous=>previous===id?'':previous);}return result;}catch(e:any){if(e.status===404||e.status===410)void removalHandler.current(id);else if(activeRef.current===id)notify(e.message);return null;}finally{if(activeRef.current===id&&ticket===modelReadEpoch.current)setModelBusy(false);}},[notify]);
  function selectSession(id:string,keepSidebar=false){if(deletedIds.current.has(id))return;if(activeRef.current===id){if(!keepSidebar)setSidebar(false);return;}clearRouteDraft();++modelReadEpoch.current;if(scrollRef.current&&activeRef.current)scrollPositions.current[activeRef.current]=scrollRef.current.scrollTop;activeRef.current=id;bottomRef.current=true;setActive(id);localStorage.setItem('pa.active',id);localStorage.removeItem('pa.emptyAfterWorkspaceRemoval');if(!keepSidebar)setSidebar(false);setDrawer('');setAttachments([]);setVisibleCount(100);setSendError('');outbox.current=null;}
  async function newSession(workspaceId?:string,passive=false){if(workspaceCreateBusy.current)return;workspaceCreateBusy.current=true;try{const view=archivedMode.current;const ws=workspaceId||currentWorkspace?.id;if(!ws)return;const s=await api<Session>('/sessions',{id:crypto.randomUUID(),workspace_id:ws});setSessionCatalog(list=>[s,...list.filter(x=>x.id!==s.id)]);if(passive&&archivedMode.current!==view)return;setQuery('');setShowArchived(false);selectSession(s.id);setWorkspaceDialog(false);void refreshLists().catch(()=>{});}catch(e:any){notify(e.message);}finally{workspaceCreateBusy.current=false;}}
  useEffect(()=>{if(auth!=='paired')return;let cancelled=false;refreshLists().then(async data=>{if(cancelled)return;if(!activeRef.current||!data.catalog.some(s=>s.id===activeRef.current)){if(data.sessions[0])selectSession(data.sessions[0].id,true);else if(showArchived){activeRef.current='';setActive('');setSnap(null);}else if(!showArchived&&data.ws[0]&&!localStorage.getItem('pa.emptyAfterWorkspaceRemoval')){const s=await api<Session>('/sessions',{id:crypto.randomUUID(),workspace_id:data.ws[0].id});if(!cancelled){selectSession(s.id);void refreshLists();}}}}).catch(e=>notify(e.message));return()=>{cancelled=true;};},[auth,showArchived]);
  useEffect(()=>{
    if(auth!=='paired'||!active)return;
    setSnap(null);setModels([]);setModelsLoadedFor('');setDraft(localStorage.getItem('pa.draft.'+active)||'');setAttachments(JSON.parse(localStorage.getItem('pa.attachments.'+active)||'[]'));setSendError('');
    const saved=localStorage.getItem('pa.outbox.'+active);outbox.current=saved?JSON.parse(saved):null;
    if(saved)setSendError('上次发送尚未确认。点击重试会使用同一操作编号，不重复派发。');
    const pendingRevision=localStorage.getItem('pa.revision.'+active);if(pendingRevision){try{const p=JSON.parse(pendingRevision);setRevision({sessionId:active,entryId:p.entry_id,kind:p.kind});}catch{}}
    void refreshSnapshot(active).catch(e=>notify(e.message));void refreshModels(active);
  },[auth,active]);
  useEffect(()=>{
    if(auth!=='paired')return;
    let listTimer:ReturnType<typeof setTimeout>|undefined;
    function syncLists(){clearTimeout(listTimer);listTimer=setTimeout(()=>void refreshLists().catch(()=>{}),100);}
    function flush(){frameRef.current=0;if(!pending.current.length||!snapshotRef.current||snapshotRef.current.session.id!==activeRef.current)return;const batch=pending.current.splice(0);setSnap(previous=>{
      if(!previous||previous.session.id!==activeRef.current)return previous;
      let next:Snapshot={...previous,projection:{...previous.projection,messages:[...previous.projection.messages],current:previous.projection.current?structuredClone(previous.projection.current):null,tools:previous.projection.tools.map(t=>({...t})),ui:[...previous.projection.ui]}};
      for(const event of batch){if(event.session_id!==activeRef.current||deletedIds.current.has(event.session_id||'')||event.seq<=next.cursor)continue;next.cursor=event.seq;
        if(event.type==='pi')applyEvent(next.projection,event.data,event.created_at);
        if(event.type==='run'){
          const run=event.data as Run;next.run=run;next.runs=[run,...next.runs.filter(r=>r.id!==run.id)];
          if(run.state==='starting'){next.projection.tools=[];next.projection.current=null;next.projection.status='正在准备原生 Pi';}
          if(!activeStates.includes(run.state)){next.projection.retry=undefined;next.projection.current=null;next.projection.ui=[];next.projection.queue={steering:[],followUp:[]};next.projection.status=stateText[run.state];}
        }
        if(event.type==='ui_resolved'||event.type==='ui_expired')next.projection.ui=next.projection.ui.filter(r=>r.id!==event.data.id);
      }
      snapshotRef.current=next;return next;
    });}
    flushPending.current=flush;
    const live=new LiveSync({
      online:()=>navigator.onLine,
      visible:()=>document.visibilityState==='visible',
      state:setConnection,
      readError:(error:any)=>{if(error?.status===401)void recheck();},
      createStream:()=>new EventSource('/api/events?engine=pi&cursor='+cursor.current),
      checkpoint:value=>{cursor.current=Math.max(cursor.current,value);},
      reset:()=>{snapshotEpoch.current++;cursor.current=0;pending.current=[];},
      sync:async reason=>{
        const id=activeRef.current;
        const syncView=async()=>{if(!id)return;
          if(reason==='reset'||snapshotRef.current?.session.id!==id){await refreshSnapshot(id);return;}
          try{const pulse=await api<PiPulse>(`/sessions/${id}/pulse`);if(activeRef.current===id&&piNeedsReconcile(pulse,snapshotRef.current))await refreshSnapshot(id);}
          catch(e:any){if(e.status===404||e.status===410)void removalHandler.current(id);else throw e;}
        };
        await Promise.all([reason==='poll'?Promise.resolve():refreshLists(),syncView()]);
      },
      update:(event:WireEvent)=>{
        cursor.current=Math.max(cursor.current,event.seq);
        if(event.type==='workspace_deleted'){workspaceRemoval.current(event.data);return;}
        if(event.type==='workspaces_changed'&&event.data?.id&&event.data?.name)setSnap(v=>v&&v.workspace.id===event.data.id?{...v,workspace:{...v.workspace,name:event.data.name}}:v);
        if(event.type==='session_deleted'){void removalHandler.current(event.data.id);return;}
        if(deletedIds.current.has(event.session_id||''))return;
        if(['sessions_changed','workspaces_changed','run'].includes(event.type))syncLists();
        if((event.type==='config_changed'||event.type==='model_changed')&&activeRef.current){const id=activeRef.current;void refreshModels(id).then(()=>refreshSnapshot(id)).catch(()=>{});}
        if(event.type==='history_changed'&&event.session_id===activeRef.current){if(event.data?.revision){snapshotEpoch.current++;pending.current=[];}void refreshSnapshot(activeRef.current).catch(()=>{});}
        if(event.session_id===activeRef.current){setLastSyncedAt(Date.now());pending.current.push(event);if(!frameRef.current)frameRef.current=requestAnimationFrame(flush);}
      }
    });
    syncController.current=live;live.start();
    const unbind=bindLiveSync(live,()=>{cancelAnimationFrame(frameRef.current);frameRef.current=0;flush();});
    return()=>{unbind();live.stop();syncController.current=null;clearTimeout(listTimer);cancelAnimationFrame(frameRef.current);frameRef.current=0;pending.current=[];flushPending.current=()=>{};};
  },[auth,refreshLists]);
  useLayoutEffect(()=>{if(!snap||snap.session.id!==active)return;const el=scrollRef.current;if(!el)return;const pos=scrollPositions.current[active];if(pos!==undefined){el.scrollTop=pos;delete scrollPositions.current[active];bottomRef.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;}else if(bottomRef.current)el.scrollTop=el.scrollHeight;},[snap?.cursor,active]);

  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setDrawer('');setSidebar(false);}if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='n'){e.preventDefault();showWorkspaceDialog();}};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);},[workspaces,currentWorkspace?.id]);
  function editDraft(value:string){setDraft(value);localStorage.setItem('pa.draft.'+active,value);if(inputRef.current){inputRef.current.style.height='auto';inputRef.current.style.height=Math.min(inputRef.current.scrollHeight,180)+'px';}}
  async function control(body:any){try{const result=await api(`/sessions/${activeRef.current}/commands`,{operation_id:crypto.randomUUID(),...body});return result;}catch(e:any){notify(e.message);throw e;}}
  async function submit(e?:React.FormEvent){
    e?.preventDefault();if(sendLock.current||!active||uploading||stopRequestRef.current===active||snap?.run?.state==='cancelling'||(!draft.trim()&&!attachments.length))return;
    if(imageBlocksSend){notify('当前模型未启用图片输入，请先切换视觉模型；图片和文字都已保留');return;}
    if(routeUnavailable&&!pendingProvider&&!routeNeedsSync){notify('当前会话原模型已不可用，请先在下方选择可用的上游与模型；输入已保留');return;}
    if(routeBlocksSend||modelSwitchRef.current===active||routeDraftRef.current?.id===active){notify('请先完成上游与模型选择，或等待状态同步；输入已保留');return;}
    sendLock.current=true;setSending(true);setSendError('');const id=active;
    let command=outbox.current;
    if(!command){command={operation_id:crypto.randomUUID(),type:running?mode:'prompt',message:inputMessage(draft,!!attachments.length),attachments:attachments.map(x=>x.id)};outbox.current=command;localStorage.setItem('pa.outbox.'+id,JSON.stringify(command));}
    try{
      await api(`/sessions/${id}/commands`,command);
      localStorage.removeItem('pa.outbox.'+id);localStorage.removeItem('pa.draft.'+id);localStorage.removeItem('pa.attachments.'+id);
      if(activeRef.current===id){outbox.current=null;setDraft('');setAttachments([]);bottomRef.current=true;setAtBottom(true);if(inputRef.current)inputRef.current.style.height='auto';}
      await refreshSnapshot(id);void refreshLists();
    }catch(e:any){
      if(activeRef.current===id){if(e instanceof ApiError&&[400,403,404,409].includes(e.status)){outbox.current=null;localStorage.removeItem('pa.outbox.'+id);setSendError(e.message);}else setSendError('发送结果尚未确认：'+(e instanceof TypeError?'连接已断开。恢复后点击重试，输入已保留。':e.message));}
    }finally{sendLock.current=false;setSending(false);}
  }
  async function upload(fileList:FileList|File[]|null){
    if(!fileList?.length||uploadLock.current||!activeRef.current||sending||snap?.session.archived)return;
    uploadLock.current=true;setUploading(true);const id=activeRef.current;const next=[...attachments];
    try{for(const file of Array.from(fileList)){
      if(next.length>=5)throw Error('每次最多附加 5 个文件');
      if(file.size+next.reduce((n,f)=>n+f.size,0)>8*1024*1024)throw Error('每条消息的附件合计不能超过 8 MB');
      if(file.type.startsWith('image/')&&!isImageMime(file.type))throw Error('图片请使用 PNG、JPEG、WebP 或 GIF；HEIC 等格式请先转换。');
      const form=new FormData();form.append('file',file);const f=await api('/sessions/'+id+'/uploads',form);next.push(f);
      if(activeRef.current===id)setAttachments([...next]);localStorage.setItem('pa.attachments.'+id,JSON.stringify(next));
    }}catch(e:any){notify(e.message);}finally{uploadLock.current=false;setUploading(false);if(fileRef.current)fileRef.current.value='';}
  }
  async function switchRoute(route:ModelRoute,thinking?:string){
    if(!snap||snap.session.id!==activeRef.current||running||modelSwitchRef.current||snap.session.archived||sending||connection!=='online')return;
    if(!models.some(m=>m.provider===route.provider&&m.id===route.model)){notify('此上游没有这个已启用模型，请先读取模型列表');return;}
    const id=activeRef.current,expected={provider:snap.session.provider,model:snap.session.model};
    modelSwitchRef.current=id;setSwitchingSession(id);++modelReadEpoch.current;
    try{
      const result=await api('/sessions/'+id+'/model',{...route,expected,...(thinking?{thinking}:{})});
      if(activeRef.current===id){
        ++modelReadEpoch.current;setModels(result.models);setLevels(result.levels);setModelsLoadedFor(id);clearRouteDraft();setModelSyncNeeded('');
        await refreshSnapshot(id);
        notify('当前会话：'+result.current.provider+' / '+result.current.model+' · '+(levelText[result.current.thinking]||result.current.thinking||''));
      }
    }catch(e:any){
      if(activeRef.current===id){
        setModelSyncNeeded(id);notify(e.message+'；未重新发送任务，正在核对实际设置');
        const [metadata,snapshot]=await Promise.all([refreshModels(id),refreshSnapshot(id).catch(()=>null)]);
        if(activeRef.current===id){if(metadata&&snapshot){clearRouteDraft();setModelSyncNeeded('');}else setModelSyncNeeded(id);}
      }
    }finally{if(modelSwitchRef.current===id)modelSwitchRef.current='';setSwitchingSession(previous=>previous===id?'':previous);if(activeRef.current===id)setModelBusy(false);}
  }
  function selectProvider(provider:string){
    if(!snap||snap.session.id!==activeRef.current||running||modelBusy||switchingSession||routeNeedsSync)return;
    const current={provider:snap.session.provider,model:snap.session.model},decision=chooseProvider(models,current,provider);
    if(decision.kind==='unchanged'){clearRouteDraft();return;}
    if(decision.kind==='switch'){clearRouteDraft();void switchRoute(decision.route);return;}
    if(decision.kind==='choose-model'){const next={id:activeRef.current,provider,base:current};routeDraftRef.current=next;setRouteDraft(next);return;}
    notify('此上游没有可用模型，请在设置中读取并启用');
  }
  function selectModel(model:string){if(!snap||!model)return;void switchRoute({provider:pendingProvider||snap.session.provider,model});}
  async function syncRoute(){const id=activeRef.current;const [m,s]=await Promise.all([refreshModels(id),refreshSnapshot(id).catch(()=>null)]);if(activeRef.current===id)setModelSyncNeeded(m&&s?'':id);}
  async function restoreSession(id:string){try{await api('/sessions/'+id,{archived:false},'PATCH');setShowArchived(false);selectSession(id);await refreshSnapshot(id);notify('会话已恢复，可以继续对话');}catch(e:any){notify(e.message);}}
  removalHandler.current=async(id:string)=>{
    if(deletedIds.current.has(id))return;deletedIds.current.add(id);clearSessionLocalState(localStorage,id);delete scrollPositions.current[id];pending.current=pending.current.filter(e=>e.session_id!==id);
    setSessions(list=>list.filter(s=>s.id!==id));setSessionCatalog(list=>list.filter(s=>s.id!==id));setRuns(list=>list.filter(r=>r.session_id!==id));setRevision(p=>p?.sessionId===id?null:p);setSessionDialog(p=>p?.session.id===id?null:p);
    const wasActive=activeRef.current===id;
    if(wasActive){activeRef.current='';setActive('');setSnap(null);setDraft('');setAttachments([]);setSendError('');setDrawer('');outbox.current=null;setModels([]);setModelsLoadedFor('');setModelBusy(false);}
    try{const data=await refreshLists();
      if(wasActive&&!activeRef.current&&!recoveringSelection.current){recoveringSelection.current=true;try{if(data.sessions[0])selectSession(data.sessions[0].id);else if(!showArchived&&data.ws[0]){const next=await api<Session>('/sessions',{id:crypto.randomUUID(),workspace_id:data.ws[0].id});if(!activeRef.current)selectSession(next.id);void refreshLists();}}finally{recoveringSelection.current=false;}}
      else if(activeRef.current)void refreshSnapshot(activeRef.current).catch(()=>{});
    }catch(e:any){notify(e.message);}
  };
  workspaceRemoval.current=(removed:RemovedWorkspace)=>{
    if(deletedWorkspaces.current.has(removed.id))return;
    deletedWorkspaces.current.add(removed.id);++listReadEpoch.current;
    const wasActive=removed.piSessionIds.includes(activeRef.current),ids=new Set(removed.piSessionIds);
    for(const id of ids){deletedIds.current.add(id);delete scrollPositions.current[id];}
    clearWorkspaceLocalState(localStorage,removed);pending.current=pending.current.filter(e=>!ids.has(e.session_id||''));
    setWorkspaces(v=>v.filter(w=>w.id!==removed.id));setSessions(v=>v.filter(s=>!ids.has(s.id)));setSessionCatalog(v=>v.filter(s=>!ids.has(s.id)));setRuns(v=>v.filter(r=>!ids.has(r.session_id)));setWorkspaceAction(v=>v?.workspace.id===removed.id?null:v);
    if(wasActive){++snapshotEpoch.current;++modelReadEpoch.current;activeRef.current='';setActive('');setSnap(null);setDraft('');setAttachments([]);setModels([]);setModelsLoadedFor('');setModelBusy(false);setSendError('');setDrawer('');setRevision(null);setSessionDialog(null);clearRouteDraft();outbox.current=null;localStorage.setItem('pa.emptyAfterWorkspaceRemoval','1');}
    void refreshLists().then(data=>{if(wasActive&&!activeRef.current&&data.sessions[0])selectSession(data.sessions[0].id);}).catch(()=>{});
  };
  async function sessionAction(action:SessionAction,session:Session){
    if(action==='rename'||action==='delete'){setSessionDialog({kind:action,session});return;}
    if(action==='restore'){await restoreSession(session.id);return;}
    try{await api('/sessions/'+session.id,{archived:true},'PATCH');const data=await refreshLists();if(activeRef.current===session.id){if(data.sessions[0])selectSession(data.sessions[0].id,true);else{activeRef.current='';setSnap(null);setActive('');if(!showArchived)void newSession(undefined,true);}}notify('已归档，可在“已归档”中查看和恢复');}catch(e:any){notify(e.message);}
  }
  const reviseMessage=useCallback((kind:'edit'|'regenerate',entryId:string)=>setRevision({sessionId:active,entryId,kind}),[active]);
  async function selectMessageVersion(versionId:string){
    if(versionBusy||!snap?.versions)return;const id=activeRef.current;setVersionBusy(true);bottomRef.current=false;
    const key='pa.version.'+id;
    try{
      const pendingBody=(versionSwitch.current?.sessionId===id?versionSwitch.current.body:null)||JSON.parse(localStorage.getItem(key)||'null');
      const body=pendingBody||{operation_id:crypto.randomUUID(),version_id:versionId,expected_leaf:snap.versions.leafId};
      if(pendingBody&&pendingBody.version_id!==versionId){notify('上次切换尚未确认，请先重新选择同一版本');return;}
      versionSwitch.current={sessionId:id,body};localStorage.setItem(key,JSON.stringify(body));
      await api(`/sessions/${id}/versions/select`,body);
      localStorage.removeItem(key);versionSwitch.current=null;snapshotEpoch.current++;pending.current=[];
      await refreshSnapshot(id);notify('已切换历史版本，没有重新执行任务');
    }catch(e:any){if([400,403,404,409].includes(e.status)){versionSwitch.current=null;localStorage.removeItem(key);}notify(e.message);await refreshSnapshot(id).catch(()=>{});}
    finally{setVersionBusy(false);}
  }
  const stopRun=useCallback(async()=>{const id=activeRef.current;stopRequestRef.current=id;try{const result=await control({type:'stop'});await refreshSnapshot(id);return result;}finally{if(stopRequestRef.current===id)stopRequestRef.current='';}},[active,refreshSnapshot]);
  useLayoutEffect(()=>{const el=inputRef.current;if(el){el.style.height='auto';el.style.height=Math.min(el.scrollHeight,180)+'px';}},[draft,active,auth]);
  useLayoutEffect(()=>{const anchor=historyAnchor.current,el=scrollRef.current;if(anchor&&el){el.scrollTop=anchor.top+el.scrollHeight-anchor.height;historyAnchor.current=null;}},[visibleCount]);
  useEffect(()=>{const composer=composerRef.current;if(!composer)return;const observer=new ResizeObserver(()=>{composer.closest<HTMLElement>('.main')?.style.setProperty('--composer-height',composer.getBoundingClientRect().height+'px');});observer.observe(composer);return()=>observer.disconnect();},[auth,!!snap]);
  useEffect(()=>{const el=scrollRef.current,content=el?.querySelector('.conversation');if(!el||!content)return;const observer=new ResizeObserver(()=>{if(bottomRef.current&&!el.contains(document.activeElement))el.scrollTop=el.scrollHeight;});observer.observe(content);return()=>observer.disconnect();},[auth,active,!!snap]);
  if(auth==='loading')return <div className="loading-page"><PiMark large/><p>正在连接你的 Mac…</p></div>;
  if(auth==='unreachable')return <div className="loading-page"><PiMark large/><p>{bootError}</p><button className="outline" onClick={()=>void boot()}>重新连接</button></div>;
  if(auth==='unpaired')return <PairScreen api={api} onPaired={()=>void boot()} initialError={bootError}/>;
  const {sessions:filtered,counts,groups}=sidebarSessions(sessionCatalog,workspaces,showArchived,query);
  const messages=snap?.projection.messages||[];
  const resultFiles=messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter((x:any)=>x.type==='toolCall'&&['write','edit'].includes(x.name)&&x.arguments?.path).map((x:any)=>x.arguments.path as string).filter((x,i,a)=>a.indexOf(x)===i);
  return <div className={'app chat-shell '+(sidebar?'sidebar-open':'')+(drawer?' drawer-open':'')+(desktopCollapsed?' sidebar-collapsed':'')}>
    {sidebar&&<button className="sidebar-backdrop" aria-label="关闭会话列表" onClick={()=>setSidebar(false)}/>}
    <AppSidebar engine="pi" open={sidebar} collapsed={desktopCollapsed} onClose={()=>setSidebar(false)} onNew={()=>showWorkspaceDialog()} query={query} onQuery={setQuery} archived={showArchived} onArchived={value=>{setQuery('');setShowArchived(value);}} counts={counts} onAddWorkspace={()=>showWorkspaceDialog(true)} connected={connection==='online'} onSettings={()=>setSettings(true)}>
      <SessionList sessions={filtered} groups={groups} workspaces={workspaces} runs={runs} active={active} query={query} archived={showArchived} onSelect={selectSession} onCreate={id=>void newSession(id)} onManage={setWorkspaceAction} onAction={(action,session)=>void sessionAction(action,session)}/>
    </AppSidebar>
    <main className="main"><header className="topbar"><button className="icon desktop-sidebar-toggle" aria-label={desktopCollapsed?'显示会话列表':'收起会话列表'} onClick={toggleDesktopSidebar}><Menu size={19}/></button>{desktopCollapsed&&<button className="icon desktop-only" aria-label="新建对话" onClick={()=>showWorkspaceDialog()}><Plus size={18}/></button>}<button className="icon mobile-only" aria-label="打开会话列表" onClick={()=>setSidebar(true)}><Menu size={21}/></button><div className="topbar-title"><button disabled={!snap} onClick={()=>snap&&setSessionDialog({kind:'rename',session:snap.session})} title="重命名会话"><strong>{snap?.session.title||'Pi'}</strong><ChevronDown size={13}/></button><span className="header-engine-badge" aria-hidden="true"><EngineMark engine="pi" size={15}/></span><span className="workspace-tag" title={snap?.workspace.path}><Folder size={12}/>{snap?.workspace.name||'选择侧边栏中的会话'}</span></div><ConnectionStatus state={connection} onRetry={()=>syncController.current?.resume()}/><button aria-label="结果" title="结果与改动记录" className={'cc-icon result-button '+(drawer?'selected':'')} onClick={()=>setDrawer(drawer?'':'results')}><FileText size={18}/><span>结果</span></button><AppearanceButton className="cc-icon topbar-theme-button" label="外观配色" iconSize={18}/><button type="button" className="cc-icon" aria-label="Pi 设置" title="设置" onClick={()=>setSettings(true)}><Settings2 size={19}/></button>{snap&&<SessionMenu session={snap.session} running={running} header onAction={(action,session)=>void sessionAction(action,session)}/>}</header>
      {snap?.session.archived===1&&<div className="archive-banner"><Archive size={15}/><span>此会话已归档，记录和附件仍然保留。</span><button className="text-button" onClick={()=>void restoreSession(snap.session.id)}>恢复并继续</button></div>}
      {snap?.lineage&&(snap.lineage.parent||snap.lineage.branches.length>0)&&<div className="lineage-bar"><span>相关对话</span><select aria-label="会话版本" value={active} onChange={e=>{const parent=snap.lineage?.parent||snap.session;const selected=[parent,...(snap.lineage?.branches||[])].find(v=>v.id===e.target.value);if(selected){setShowArchived(!!selected.archived);selectSession(selected.id);}}}><option value={(snap.lineage.parent||snap.session).id}>原会话 · {(snap.lineage.parent||snap.session).title}</option>{snap.lineage.branches.map((v,i)=><option key={v.id} value={v.id}>分支 {i+1} · {v.title}{v.archived?'（已归档）':''}</option>)}</select><small>文件不会随会话回滚</small></div>}
      <div ref={scrollRef} className="scroll-area" onScroll={()=>{const el=scrollRef.current!;bottomRef.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;setAtBottom(bottomRef.current);}}><div className="conversation">
        {!snap&&!active?<section className="welcome cc-welcome"><div className="engine-welcome-badge"><EngineMark engine="pi" size={26}/></div><h1>交给 Pi。</h1><p>Mac 原生执行，跨端随时继续。<br/>会话与 Claude、Antigravity 独立，项目目录共用。</p><button className="cc-primary" onClick={()=>showWorkspaceDialog(true)}><Plus size={16}/>添加工作区</button></section>:!snap?<div className="loading-conversation"><LoaderCircle className="spin"/><span>{showArchived?'暂无已选归档会话，请从会话列表查看或恢复':'正在读取会话'}</span></div>:<>
        {!messages.length&&!snap.projection.current&&<section className="welcome cc-welcome"><div className="engine-welcome-badge"><EngineMark engine="pi" size={26}/></div><h1>想做的事，交给 Pi。</h1><p>Mac 原生执行，跨端随时继续。<br/>会话与 Claude、Antigravity 独立，项目目录共用。</p></section>}
        {messages.length>visibleCount&&<button className="load-history" onClick={()=>{const el=scrollRef.current;if(el)historyAnchor.current={height:el.scrollHeight,top:el.scrollTop};setVisibleCount(n=>n+100);}}>加载更早的 {Math.min(messages.length-visibleCount,100)} 条记录</button>}
        <Conversation key={active} messages={messages} current={snap.projection.current} tools={snap.projection.tools} running={running} status={snap.projection.status} visibleCount={visibleCount} runs={snap.runs} attachments={snap.attachments} sessionId={active} workspacePath={snap.workspace.path} disabled={running||versionBusy||!!snap.session.archived} onRevision={reviseMessage} versions={snap.versions?.controls} onVersion={id=>void selectMessageVersion(id)}/>
        {snap.run&&['queued','starting'].includes(snap.run.state)&&<div className="queued-run"><Clock size={16}/><span>{snap.run.state==='queued'?'正在等待执行名额或文件操作完成，随后自动开始。':'正在准备原生 Pi…'}</span></div>}
        {snap.versions?.fallback&&<button className="text-button" disabled={running||versionBusy} onClick={()=>void selectMessageVersion(snap.versions!.fallback!.choices[0].id)}>查看修改前的版本</button>}
        <CompactionNotice value={snap.projection.compaction}/>
        {running&&snap.projection.retry&&<details className="retry-notice"><summary>上游请求失败 · 正在尝试恢复（{snap.projection.retry.attempt}/{snap.projection.retry.maxAttempts}）</summary><p>{snap.projection.retry.error}</p><small>这是同一任务中的模型请求重试，不是重新执行整条任务。可以随时停止。</small></details>}
        {snap.projection.ui.map(r=><Interaction key={r.id} request={r} onSend={control}/>)}
        {(snap.projection.queue.steering.length>0||snap.projection.queue.followUp.length>0)&&<div className="queue"><div className="row"><Clock size={14}/><strong>已接收的后续指令</strong><button className="text-button" onClick={()=>void control({type:'clear_queue'}).catch(()=>{})}>清空队列</button></div>{snap.projection.queue.steering.map((m,i)=><div key={'s'+i}><span>补充方向</span>{m}</div>)}{snap.projection.queue.followUp.map((m,i)=><div key={'f'+i}><span>完成后再做</span>{m}</div>)}</div>}
        {snap.run?.error&&<div className="run-error"><AlertCircle size={17}/><div><strong>{stateText[snap.run.state]}</strong><p>{snap.run.error}</p><small>已有文件改动不会回滚；继续前可先检查执行记录。</small></div></div>}
        {snap.run&&!running&&<RunFinish run={snap.run} onRecords={()=>setDrawer('logs')}/>}
        </>}
      </div></div>
      {!atBottom&&<button className="jump-bottom" onClick={()=>{bottomRef.current=true;scrollRef.current?.scrollTo({top:scrollRef.current.scrollHeight,behavior:'smooth'});}}><ArrowDown size={15}/>回到最新</button>}
      <div ref={composerRef} className="composer-wrap"><ExecutionStatus run={snap?.run||null} projection={snap?.projection||null} running={running} connection={connection} lastSyncedAt={lastSyncedAt} archived={!!snap?.session.archived}>{running&&<InlineSelect className="send-mode-picker" label="发送方式" display={mode==='steer'?'补充方向':'完成后再做'} value={mode} onChange={e=>setMode(e.target.value as 'steer'|'follow_up')}><option value="steer">补充方向</option><option value="follow_up">完成后再做</option></InlineSelect>}</ExecutionStatus>
        <form className="composer" onSubmit={submit} onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}} onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();void upload(e.dataTransfer.files);}}}>
          {(attachments.length>0||uploading)&&<div className="attachment-pills">{attachments.map(f=><span key={f.id}>{isImageMime(f.mime)?<ImageThumbnail id={f.id} name={f.name}/>:<Paperclip size={12}/>}<span className="attachment-name">{f.name}</span><small>{size(f.size)}</small><button type="button" aria-label={'移除附件 '+f.name} onClick={()=>{const next=attachments.filter(x=>x.id!==f.id);setAttachments(next);localStorage.setItem('pa.attachments.'+active,JSON.stringify(next));}}><X size={13}/></button></span>)}{uploading&&<span><LoaderCircle className="spin" size={13}/>正在上传…</span>}</div>}
          <textarea ref={inputRef} aria-label="消息" placeholder={running?'继续补充要求，或安排下一件事…':'交给 Pi 做点什么…'} value={draft} onChange={e=>editDraft(e.target.value)} onPaste={e=>{const images=clipboardImages(e.clipboardData);if(images.length){e.preventDefault();void upload(images);}}} rows={1} readOnly={sending||!!outbox.current} disabled={!active||!!snap?.session.archived} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&matchMedia('(min-width: 701px)').matches){e.preventDefault();void submit();}}}/>
          {imageBlocksSend&&<div className="image-input-warning" role="status">当前 {snap?.session.model} 未启用图片输入，图片尚未发送。请切换支持图片的模型，或在<button type="button" onClick={()=>setSettings(true)}>模型上游设置</button>中核对能力。</div>}
          {routeUnavailable&&!pendingProvider&&!routeNeedsSync&&<div className="route-pending-notice" role="status"><span>原模型 <strong>{[snap?.session.provider,snap?.session.model].filter(Boolean).join(' / ')||'未配置'}</strong> 当前不可用，请在下方重选后再继续对话；历史记录完整保留。</span>{!models.length&&<button type="button" onClick={()=>setSettings(true)}>配置上游</button>}</div>}
          {pendingProvider&&<div className="route-pending-notice" role="status"><span>请选择 <strong>{pendingProvider}</strong> 的模型；当前仍为 {snap?.session.provider} / {snap?.session.model}。</span><button type="button" disabled={switching} onClick={clearRouteDraft}>取消切换</button></div>}
          {routeNeedsSync&&<div className="route-pending-notice" role="alert"><span>模型设置待核对，输入已保留。</span><button type="button" onClick={()=>void syncRoute()}>同步模型设置</button></div>}
          <div className="composer-bar composer-linked-bar"><input ref={fileRef} type="file" hidden multiple onChange={e=>void upload(e.target.files)}/><button type="button" className="cc-icon cc-function-button" aria-label="Pi 功能与设置" onClick={()=>setSettings(true)}><Settings2 size={17}/><span>功能</span></button><button type="button" className="icon cc-icon" aria-label="添加附件" title="添加附件" disabled={uploading||!active} onClick={()=>fileRef.current?.click()}>{uploading?<LoaderCircle size={18} className="spin"/>:<Paperclip size={18}/>}</button>

            <span className="spacer"/>
            <ComposerAction key={'action:'+active} runId={snap?.run?.id||''} running={running} cancelling={snap?.run?.state==='cancelling'} hasContent={!!draft.trim()||!!attachments.length} sending={sending} retry={!!sendError} canSend={!imageBlocksSend&&!routeBlocksSend&&!!active&&(!!draft.trim()||!!attachments.length)&&!uploading&&!snap?.session.archived} onStop={stopRun}/>
          </div></form>
        <ConversationModelControls key={active} current={{provider:snap?.session.provider||'',model:snap?.session.model||''}} thinking={snap?.session.thinking||'off'} models={models} levels={levels} pendingProvider={pendingProvider} disabled={running||modelBusy||!!switchingSession||routeNeedsSync||sending||!routeViewReady||!!snap?.session.archived||connection!=='online'} loading={modelBusy} onProvider={selectProvider} onModel={selectModel} onThinking={thinking=>snap&&void switchRoute({provider:snap.session.provider,model:snap.session.model},thinking)} onSettings={()=>setSettings(true)}/>
        {sendError&&<div className="send-error" role="alert"><AlertCircle size={13}/><span>{sendError}</span><button onClick={()=>void submit()}>重试</button></div>}
        <div className="composer-footer"><span>Enter 发送 · Shift Enter 换行</span></div>
      </div>
    </main>
    {drawer&&snap&&<><button className="drawer-backdrop" aria-label="关闭结果面板" onClick={()=>setDrawer('')}/><aside className="drawer" aria-label="任务结果"><div className="drawer-head"><strong>任务结果</strong><button className="icon" aria-label="关闭结果面板" onClick={()=>setDrawer('')}><X/></button></div><div className="drawer-tabs">{(['results','changes','logs'] as const).map(tab=><button className={drawer===tab?'active':''} key={tab} onClick={()=>setDrawer(tab)}>{tab==='results'?'文件':tab==='changes'?'改动':'执行记录'}</button>)}</div><div className="drawer-body">
      {drawer==='results'?<><h3>文件与附件</h3><p className="subtle">以下文件由实际工具调用或上传记录定位，获取的是文件当前版本。</p>{resultFiles.map(path=><a className="file-result" key={path} href={`/api/sessions/${active}/file?path=${encodeURIComponent(path)}`} download><FileText size={19}/><span>{path.split('/').at(-1)}<small>{path}</small></span><Download size={16}/></a>)}{snap.attachments.map(f=><a className="file-result" key={f.id} href={'/api/uploads/'+f.id} download><Paperclip size={18}/><span>{f.name}<small>上传附件 · {size(f.size)}</small></span><Download size={16}/></a>)}{!resultFiles.length&&!snap.attachments.length&&<div className="empty-results"><FileText/><p>这段对话还没有文件。<br/>回答和执行结果仍然保存在会话中。</p></div>}<a className="outline export-link" href={`/api/sessions/${active}/transcript`} download><Download size={14}/>导出原生 Pi 会话</a></>:drawer==='changes'?<><h3>文件改动</h3><p className="subtle">工作区当前差异可能包含你原有的修改，不全部归因于 Pi。执行前基线也一并保留。</p>{snap.run?.changes&&JSON.parse(snap.run.changes).available?<><details><summary>执行前工作区状态</summary><pre>{snap.run.baseline?JSON.parse(snap.run.baseline).status||'干净工作区':'未记录'}</pre></details><pre className="diff-view">{JSON.parse(snap.run.changes).diff||JSON.parse(snap.run.changes).status||'没有检测到 Git 差异'}</pre></>:<div className="empty-results"><GitCompare/><p>{running?'任务结束后生成差异记录。':'这个工作区没有可用的 Git 差异。'}</p></div>}</>:<><h3>执行记录</h3><div className="run-history">{snap.runs.map(r=><details key={r.id} open={r.id===snap.run?.id}><summary><span className={'dot '+(['failed','interrupted'].includes(r.state)?'amber':'')}/>{stateText[r.state]}<small>{duration(r)}</small></summary><p>{r.message}</p><code>{r.id}</code>{r.error&&<p className="error-text">{r.error}</p>}</details>)}</div>{messages.filter(m=>m.role==='toolResult').map((m,i)=><details className="log-result" key={i}><summary><Terminal size={14}/>{m.toolName} {m.isError?'· 失败':'· 已返回'}</summary><pre>{textOf(m.content)}</pre></details>)}</>}
    </div></aside></>}
    {revision&&<RevisionDialog key={revision.sessionId+revision.entryId+revision.kind} selection={revision} api={api} onClose={()=>setRevision(null)} onCreated={id=>{setRevision(null);setShowArchived(false);if(id===activeRef.current){snapshotEpoch.current++;pending.current=[];void refreshSnapshot(id);}else selectSession(id);void refreshLists();notify(id===active?'已在当前会话继续，旧内容可切换查看':'已在新会话继续');}}/>}
    {workspaceAction&&<WorkspaceActionDialog key={workspaceAction.kind+workspaceAction.workspace.id} selection={workspaceAction} api={api} onClose={()=>setWorkspaceAction(null)} onRenamed={w=>{setWorkspaceAction(null);setWorkspaces(v=>v.map(x=>x.id===w.id?w:x));setSnap(v=>v&&v.workspace.id===w.id?{...v,workspace:w}:v);void refreshLists().catch(()=>{});notify('工作区名称已更新');}} onDeleted={r=>{setWorkspaceAction(null);workspaceRemoval.current(r);notify(r.cleanup.complete?'工作区已删除，Mac 项目文件保留':`工作区已移除，${r.cleanup.pendingFiles} 项本地历史待清理；项目文件保留`);}}/>}
    {workspaceDialog&&<WorkspaceDialog key={workspaceDialogAdd?'add':'create'} initialAdd={workspaceDialogAdd} workspaces={workspaces} currentId={currentWorkspace?.id} api={api} onClose={()=>setWorkspaceDialog(false)} onChoose={id=>void newSession(id)} onAdded={()=>void refreshLists()}/>}
    {settings&&<SettingsDialog api={api} onClose={()=>setSettings(false)} notify={notify} onChanged={()=>active&&void refreshModels(active).then(()=>refreshSnapshot(active))} onLogout={()=>void boot()} currentSession={snap?{id:snap.session.id,provider:snap.session.provider,model:snap.session.model,running,archived:!!snap.session.archived}:undefined} onSessionChanged={async()=>{const id=activeRef.current;if(id)await Promise.all([refreshModels(id),refreshSnapshot(id)]);}}/>}
    {sessionDialog&&<SessionActionDialog key={sessionDialog.kind+sessionDialog.session.id} selection={sessionDialog} api={api} onClose={()=>setSessionDialog(null)} onUpdated={s=>{setSessionDialog(null);if(s.id===activeRef.current)void refreshSnapshot(s.id);void refreshLists();notify('会话名称已更新');}} onDeleted={receipt=>{setSessionDialog(null);void removalHandler.current(receipt.id);notify(receipt.cleanup?.complete?'会话已删除，独有的本地文件已清理':`会话记录已删除，${receipt.cleanup?.pendingFiles||0} 个本地文件待空闲时清理`);}}/>}
    {toast&&<div className="toast" role="status"><AlertCircle size={15}/>{toast}<button className="icon small" aria-label="关闭提示" onClick={()=>setToast('')}><X size={14}/></button></div>}
  </div>;
}
const ClaudeChatApp=React.lazy(()=>import('./ClaudeChatApp.js'));
const AgyChatApp=React.lazy(()=>import('./AgyChatApp.js'));
const agyPage=['/antigravity','/antigravity/','/agy','/agy/'].includes(location.pathname);
const claudePage=location.pathname==='/claude'||location.pathname==='/claude/'||location.pathname==='/claude/terminal';
createRoot(document.getElementById('root')!).render(agyPage?<React.Suspense fallback={<div className="loading-page">正在打开 Antigravity…</div>}><AgyChatApp api={api}/></React.Suspense>:claudePage?<React.Suspense fallback={<div className="loading-page">正在打开 Claude…</div>}><ClaudeChatApp api={api}/></React.Suspense>:<App/>);
if('serviceWorker'in navigator&&import.meta.env.PROD)navigator.serviceWorker.register('/sw.js?v='+import.meta.env.VITE_SW_VERSION,{scope:'/',updateViaCache:'none'}).catch(()=>{});
