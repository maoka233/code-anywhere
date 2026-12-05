import {ClaudeBackgroundTasks} from './ClaudeBackgroundTasks.js';
import {WorkspaceActionDialog} from './WorkspaceActions.js';
import type {WorkspaceSelection} from '../shared/workspace-actions.js';
import {clearWorkspaceLocalState,type RemovedWorkspace} from './workspace-client.js';
import {LiveSync,bindLiveSync,type ConnectionState} from './live-sync.js';
import {useConnectionAuth} from './connection-auth.js';
import React,{useState,useEffect,useRef,useCallback,useLayoutEffect} from 'react';
import {Plus,Menu,X,Search,ChevronDown,FolderOpen,Settings2,MessageSquare,ArrowUp,Square,Paperclip,Command,Copy,Archive,FileText,LoaderCircle,ArrowDown} from 'lucide-react';
import {PairScreen} from './PairScreen.js';import {Modal} from './Modal.js';import {WorkspaceDialog} from './WorkspaceDialog.js';
import {ClaudeMessages,ClaudeRunStatus} from './ClaudeChatMessages.js';import {ClaudeApproval} from './ClaudeChatApproval.js';
import {applyChatPatch,claudeActive,modeLabels,type ChatRun,type ChatSession,type ChatSnapshot,type ChatMetadata,type ChatPatch,type ClaudeMode} from '../shared/claude-chat.js';
import type {ClaudeConnection} from '../shared/claude-connections.js';
import {ClaudeConnectionsDialog} from './ClaudeConnections.js';import type {Workspace} from '../shared/types.js';
import './claude-chat.css';
import {AppSidebar,SidebarRow} from './AppSidebar.js';
import {ConnectionStatus} from './ConnectionStatus.js';
import {WorkspaceSessionTree} from './WorkspaceSessionTree.js';
import {sidebarSessions} from '../shared/sidebar-sessions.js';
import {SessionMenu,SessionActionDialog,type SessionDialogSelection} from './SessionActions.js';
import {InlineSelect} from './InlineSelect.js';
import {ComposerSelectors} from './ComposerSelectors.js';
import {useChatViewport} from './useChatViewport.js';
import type {SessionAction} from '../shared/session-actions.js';
import './chat-layout.css';
import {EngineMark} from './EngineMarks.js';
import {AppearanceButton} from './AppearanceSettings.js';
import './ui-polish.css';
import {ClaudeHistoryDialog,ClaudeVersionControls} from './ClaudeHistoryDialog.js';
import {claudeCapabilities} from '../shared/claude-capabilities.js';
import {effortChoices,effortLabels,effortUnavailable,permissionDescriptions,nativeSettingCommand,resolvedModelInfo} from '../shared/claude-native-settings.js';
import {RunFinish} from './RunFinish.js';
import {ClaudeRunRecords} from './ClaudeRunRecords.js';
import {clipboardImages} from './clipboard-images.js';
import {inputMessage} from '../shared/image-input.js';
import {useClaudeAttachments} from './claude-attachments.js';
type Api=<T=any>(path:string,body?:unknown,method?:string)=>Promise<T>;
const modes=Object.entries(modeLabels) as [ClaudeMode,string][];
const nativeLabels:Record<string,string>={compact:'整理上下文',init:'创建项目说明',review:'检查代码改动','security-review':'安全检查',memory:'项目记忆',status:'原生会话状态','output-style':'输出风格',doctor:'运行诊断',plugins:'插件管理',skills:'技能列表'};
export default function ClaudeChatApp({api}:{api:Api}){
 useChatViewport();
 const [workspaceAction,setWorkspaceAction]=useState<WorkspaceSelection|null>(null);
 const deletedWorkspaces=useRef(new Set<string>()),workspaceRemoval=useRef<(value:RemovedWorkspace)=>void>(()=>{});
 const [workspaceAdd,setWorkspaceAdd]=useState(false),workspaceCreateBusy=useRef(false);
 function showWorkspaceDialog(add=false){setWorkspaceAdd(add);setPanel('workspace');}
 const [historySelection,setHistorySelection]=useState<{messageId?:string;versionId?:string}|null>(null);
 const [sessionDialog,setSessionDialog]=useState<SessionDialogSelection<ChatSession>|null>(null),[notice,setNotice]=useState('');
 const deletedIds=useRef(new Set<string>()),sessionsRef=useRef<ChatSession[]>([]),listTicket=useRef(0),removal=useRef<(id:string)=>void>(()=>{});
 const [activeRuns,setActiveRuns]=useState<ChatRun[]>([]),[renameTarget,setRenameTarget]=useState<ChatSession|null>(null);
 const {auth,boot,bootError,recheck}=useConnectionAuth(api);const [error,setError]=useState('');
 const [sessions,setSessions]=useState<ChatSession[]>([]),[profiles,setProfiles]=useState<ClaudeConnection[]>([]),[profilesLoaded,setProfilesLoaded]=useState(false),[workspaces,setWorkspaces]=useState<Workspace[]>([]);
 const [active,setActive]=useState(localStorage.getItem('pa.chat.active')||''),[workspace,setWorkspace]=useState(localStorage.getItem('pa.chat.workspace')||''),[profile,setProfile]=useState(''),[defaultProfile,setDefaultProfile]=useState(''),[newProfile,setNewProfile]=useState('');
 const [snap,setSnap]=useState<ChatSnapshot|null>(null),[sessionConnection,setSessionConnection]=useState<ConnectionState>('connecting'),[catalogConnection,setCatalogConnection]=useState<ConnectionState>('connecting'),[sidebar,setSidebar]=useState(false),[collapsed,setCollapsed]=useState(()=>localStorage.getItem('pa.sidebarCollapsed')==='1'),[archived,setArchived]=useState(false),[search,setSearch]=useState('');
 const [bypassConfirm,setBypassConfirm]=useState<{id:string;revision:number}|null>(null);
 const settingsRequest=useRef<any>(null),[settingsPending,setSettingsPending]=useState(false);
 const [draft,setDraft]=useState(''),[sending,setSending]=useState(false),[settingsBusy,setSettingsBusy]=useState(false),[atBottom,setAtBottom]=useState(true);
 const [panel,setPanel]=useState<'commands'|'files'|'tasks'|'mcp'|'context'|'usage'|'settings'|'workspace'|'rename'|'model'|'mode'|'capabilities'|'records'|'effort'|''>(''),[commandSearch,setCommandSearch]=useState(''),[panelData,setPanelData]=useState<any>(null),[rename,setRename]=useState(''),[customModel,setCustomModel]=useState('');
 const activeRef=useRef(active),snapshot=useRef(snap),scroll=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null),file=useRef<HTMLInputElement>(null),bottom=useRef(true),frame=useRef(0),cursor=useRef(0),generation=useRef(0),pending=useRef<{seq:number;patches:ChatPatch[]}[]>([]),outbox=useRef<any>(null),sendLock=useRef(false);
 const connection=active?sessionConnection:catalogConnection,connected=connection==='online';
 const syncController=useRef<LiveSync|null>(null),catalogController=useRef<LiveSync|null>(null),snapshotVersion=useRef(0),appliedVersion=useRef(0),snapshotReads=useRef(new Map<string,Promise<ChatSnapshot|undefined>>()),flushPending=useRef<()=>void>(()=>{});
 activeRef.current=active;snapshot.current=snap;sessionsRef.current=sessions;
 const current=snap?.session.id===active?snap.session:sessions.find(s=>s.id===active),ws=workspaces.find(w=>w.id===(current?.workspace_id||workspace))||workspaces[0];
 const activeProfile=current?profiles.find(p=>p.id===current.profile_id):undefined,profileUnavailable=profilesLoaded&&!!current&&!current.archived&&(!activeProfile||!activeProfile.hasKey);
 const running=!!snap?.run&&claudeActive.includes(snap.run.state),background=snap?.tasks.filter(t=>t.state==='running').length||0;
 const attachmentBlocked=!!current?.archived||sending||!!outbox.current;
 const {attachments,uploading,busy:uploadsBusy,upload:uploadAttachments,clear:clearAttachments,remove:removeAttachment}=useClaudeAttachments(active,{api,blocked:attachmentBlocked,deleted:id=>deletedIds.current.has(id),onError:setError});
 const chosenModel=resolvedModelInfo(snap?.metadata.models||[],current?.model||snap?.metadata.model||''),levels=chosenModel?.supportedEffortLevels||[];
 const effortReason=(value:any)=>effortUnavailable(snap?.metadata.models||[],current?.model||snap?.metadata.model||'',value);
 useEffect(()=>{try{settingsRequest.current=JSON.parse(localStorage.getItem('pa.chat.settings.pending.'+active)||'null');}catch{settingsRequest.current=null;}setSettingsPending(!!settingsRequest.current);setBypassConfirm(null);},[active]);
 const refreshLists=useCallback(async()=>{const ticket=++listTicket.current;const [d,w]=await Promise.all([api<{sessions:ChatSession[];profiles:ClaudeConnection[];runs:ChatRun[];defaultProfileId:string}>('/claude-chat'),api<Workspace[]>('/workspaces')]);d.sessions=d.sessions.filter(s=>!deletedIds.current.has(s.id)&&!deletedWorkspaces.current.has(s.workspace_id));if(ticket!==listTicket.current)return {...d,w};sessionsRef.current=d.sessions;setSessions(d.sessions);if(activeRef.current&&!d.sessions.some(s=>s.id===activeRef.current))removal.current(activeRef.current);setActiveRuns(d.runs);setProfiles(d.profiles);setProfilesLoaded(true);setDefaultProfile(d.defaultProfileId);setNewProfile(previous=>d.profiles.some(p=>p.id===previous)?previous:d.defaultProfileId);setWorkspaces(w.filter(x=>!deletedWorkspaces.current.has(x.id)));return {...d,w};},[api]);

 useEffect(()=>{if(auth!=='paired')return;localStorage.removeItem('pa.chat.profile');void refreshLists().then(d=>{if(!workspace&&d.w[0])setWorkspace(d.w[0].id);setNewProfile(d.defaultProfileId);}).catch(()=>{});},[auth]);
 function select(s:ChatSession){if(deletedIds.current.has(s.id))return;setHistorySelection(null);activeRef.current=s.id;setActive(s.id);setWorkspace(s.workspace_id);setProfile(s.profile_id);setSidebar(false);setPanel('');setArchived(!!s.archived);localStorage.setItem('pa.chat.active',s.id);localStorage.setItem('pa.chat.workspace',s.workspace_id);}
 removal.current=(id:string)=>{
  deletedIds.current.add(id);localStorage.removeItem('pa.claude.history.pending.'+id);setHistorySelection(null);localStorage.removeItem('pa.chat.draft.'+id);localStorage.removeItem('pa.chat.settings.pending.'+id);localStorage.removeItem('pa.chat.outbox.'+id);clearAttachments(id);setSessions(v=>v.filter(s=>s.id!==id));setActiveRuns(v=>v.filter(r=>r.session_id!==id));
  if(activeRef.current!==id)return;
  ++generation.current;pending.current=[];cancelAnimationFrame(frame.current);frame.current=0;cursor.current=0;outbox.current=null;setSnap(null);setDraft('');setPanel('');setSessionDialog(null);
  const next=sessionsRef.current.find(s=>s.id!==id&&!deletedIds.current.has(s.id)&&s.workspace_id===ws?.id&&!!s.archived===archived);
  if(next)select(next);else{activeRef.current='';setActive('');setSessionConnection('connecting');localStorage.removeItem('pa.chat.active');}
 };
 workspaceRemoval.current=(removed:RemovedWorkspace)=>{
  if(deletedWorkspaces.current.has(removed.id))return;deletedWorkspaces.current.add(removed.id);++listTicket.current;
  const ids=new Set(removed.claudeSessionIds),wasActive=ids.has(activeRef.current);for(const id of ids){deletedIds.current.add(id);clearAttachments(id);}clearWorkspaceLocalState(localStorage,removed);
  setWorkspaces(v=>v.filter(w=>w.id!==removed.id));setSessions(v=>v.filter(s=>!ids.has(s.id)));sessionsRef.current=sessionsRef.current.filter(s=>!ids.has(s.id));setActiveRuns(v=>v.filter(r=>!ids.has(r.session_id)));setWorkspaceAction(v=>v?.workspace.id===removed.id?null:v);
  if(workspace===removed.id)setWorkspace('');
  if(wasActive){++generation.current;pending.current=[];cancelAnimationFrame(frame.current);frame.current=0;cursor.current=0;activeRef.current='';setActive('');setSnap(null);setDraft('');outbox.current=null;setPanel('');setSessionDialog(null);setHistorySelection(null);setSessionConnection('connecting');const next=sessionsRef.current.find(s=>!!s.archived===archived);if(next)select(next);}
  void refreshLists().catch(()=>{});
 };
 useEffect(()=>{
   if(auth!=='paired')return;let closed=false,timer:ReturnType<typeof setTimeout>|undefined;
   const refresh=()=>{clearTimeout(timer);timer=setTimeout(()=>{if(!closed)void refreshLists().catch(()=>{});},120);};
   const live=new LiveSync({
     createStream:()=>new EventSource('/api/claude-chat/changes'),eventName:'change',pollMs:60000,
     online:()=>navigator.onLine,visible:()=>document.visibilityState==='visible',
     state:state=>{if(!closed)setCatalogConnection(state);},
     readError:(error:any)=>{if(!closed&&error?.status===401)void recheck();},
     sync:async()=>{await refreshLists();},
     update:e=>{if(closed)return;if(e.type==='workspace_deleted'){workspaceRemoval.current(e);return;}
       if(e.type==='claude_session_deleted')removal.current(e.id);
       else if(e.id===activeRef.current){if(e.historyChanged)++snapshotVersion.current;void reload(e.id).catch(()=>{});}
       refresh();
     }
   });
   catalogController.current=live;if(!activeRef.current)syncController.current=live;live.start();const unbind=bindLiveSync(live);
   return()=>{closed=true;unbind();live.stop();clearTimeout(timer);if(catalogController.current===live)catalogController.current=null;if(syncController.current===live)syncController.current=null;};
 },[auth,refreshLists]);
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice]);
 const reload=useCallback((id:string)=>{
   const ticket=generation.current,version=snapshotVersion.current,key=id+':'+ticket+':'+version;
   const existing=snapshotReads.current.get(key);if(existing)return existing;
   const request=(async()=>{let data:ChatSnapshot;
     try{data=await api<ChatSnapshot>(`/claude-chat/${id}/snapshot`);}
     catch(e:any){if(ticket!==generation.current||version!==snapshotVersion.current||activeRef.current!==id)return;if([404,410].includes(e.status)){removal.current(id);return;}throw e;}
     if(deletedIds.current.has(id)||ticket!==generation.current||version!==snapshotVersion.current||activeRef.current!==id)return;
     const replace=appliedVersion.current<version,current=snapshot.current;
     if(!replace&&current?.session.id===id&&(data.cursor<current.cursor||data.session.revision<current.session.revision))return;
     appliedVersion.current=version;pending.current=pending.current.filter(e=>e.seq>data.cursor);
     cursor.current=pending.current.reduce((max,e)=>Math.max(max,e.seq),data.cursor);
     snapshot.current=data;setSnap(data);
     if(pending.current.length&&!frame.current)frame.current=requestAnimationFrame(()=>flushPending.current());
     return data;
   })().finally(()=>{snapshotReads.current.delete(key);});
   snapshotReads.current.set(key,request);return request;
 },[api]);
 useEffect(()=>{
   const epoch=++generation.current;++snapshotVersion.current;pending.current=[];cancelAnimationFrame(frame.current);frame.current=0;cursor.current=0;snapshot.current=null;setSnap(null);setSessionConnection('connecting');setError('');setDraft(active?localStorage.getItem('pa.chat.draft.'+active)||'':'');outbox.current=null;try{const saved=localStorage.getItem('pa.chat.outbox.'+active);if(saved){outbox.current=JSON.parse(saved);setDraft(outbox.current.message);setError('上次发送结果待确认。重试将使用原操作编号，不会重复派发。');}}catch{}bottom.current=true;setAtBottom(true);
   if(auth!=='paired'||!active){syncController.current=catalogController.current;return;}
   let closed=false;const valid=()=>!closed&&generation.current===epoch&&!deletedIds.current.has(active);
   function flush(){
     frame.current=0;if(!pending.current.length||!valid()||snapshot.current?.session.id!==active)return;
     const batch=pending.current.splice(0);setSnap(previous=>{
       if(!previous||previous.session.id!==active)return previous;let value=previous;
       for(const e of batch){if(e.seq<=value.cursor)continue;for(const p of e.patches)value=applyChatPatch(value,p);value={...value,cursor:e.seq};}
       snapshot.current=value;return value;
     });
   }
   flushPending.current=flush;
   const live=new LiveSync({
     createStream:()=>new EventSource(`/api/claude-chat/${active}/events?cursor=${cursor.current}`),
     online:()=>navigator.onLine,visible:()=>document.visibilityState==='visible',
     state:state=>{if(valid())setSessionConnection(state);},
     readError:(error:any)=>{if(valid()&&error?.status===401)void recheck();},
     reset:()=>{++snapshotVersion.current;cursor.current=0;pending.current=[];cancelAnimationFrame(frame.current);frame.current=0;},
     sync:async reason=>{
       if(!valid())return;cancelAnimationFrame(frame.current);frame.current=0;flush();
       if(reason==='reset'||snapshot.current?.session.id!==active){await reload(active);return;}
       const version=snapshotVersion.current;
       try {
         const pulse=await api<{cursor:number;revision:number;runState:string|null}>(`/claude-chat/${active}/pulse`);
         if(valid()&&version===snapshotVersion.current&&(pulse.cursor>(snapshot.current?.cursor??0)||pulse.revision!==snapshot.current?.session.revision||pulse.runState!==(snapshot.current?.run?.state??null)))await reload(active);
       } catch(e:any) {if(valid()&&[404,410].includes(e.status))removal.current(active);else throw e;}
     },
     update:e=>{
       if(!valid()||!Number.isSafeInteger(e.seq)||e.seq<=cursor.current)return;cursor.current=e.seq;
       pending.current.push({seq:e.seq,patches:e.data.patches});if(!frame.current)frame.current=requestAnimationFrame(flush);
       if(e.data.patches.some((p:ChatPatch)=>p.type==='run'&&!claudeActive.includes(p.run.state)))void refreshLists().catch(()=>{});
     }
   });
   syncController.current=live;live.start();
   void api<ChatMetadata>(`/claude-chat/${active}/metadata`).then(m=>{if(valid())setSnap(s=>s&&s.session.id===active?{...s,metadata:{...s.metadata,...m}}:s);}).catch(e=>{if(valid()){if([404,410].includes(e.status))removal.current(active);else if(e.status===401)void recheck();else if(e.status)setError(e.message);}});
   const unbind=bindLiveSync(live,()=>{cancelAnimationFrame(frame.current);frame.current=0;flush();});
   return()=>{closed=true;unbind();live.stop();if(syncController.current===live)syncController.current=null;cancelAnimationFrame(frame.current);frame.current=0;flushPending.current=()=>{};};
 },[auth,active,api,reload]);
 useLayoutEffect(()=>{if(bottom.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[snap?.cursor,active]);
 useLayoutEffect(()=>{if(input.current){input.current.style.height='auto';input.current.style.height=Math.min(input.current.scrollHeight,180)+'px';}},[draft]);

 function changeDraft(value:string){setDraft(value);if(active)localStorage.setItem('pa.chat.draft.'+active,value);}
 async function create(workspaceId?:string){if(workspaceCreateBusy.current)return;const id=workspaceId||ws?.id;if(!id)return;const selected=newProfile||defaultProfile;if(!profiles.some(p=>p.id===selected)){setPanel('settings');setError('请先添加上游并设置新对话默认连接');return;}workspaceCreateBusy.current=true;try{const s=await api<ChatSession>('/claude-chat',{id:crypto.randomUUID(),workspace_id:id,profile_id:selected});await refreshLists();setSearch('');select(s);}catch(e:any){setError(e.message);}finally{workspaceCreateBusy.current=false;}}
 async function chooseWorkspace(id:string){setWorkspace(id);localStorage.setItem('pa.chat.workspace',id);setPanel('');const first=sessions.find(s=>s.workspace_id===id&&!s.archived);if(first)select(first);else{setActive('');setSnap(null);localStorage.removeItem('pa.chat.active');}setSidebar(false);}
 async function configure(b:Record<string,any>,confirmed=false){
  if(!current||settingsBusy||running||background>0)return false;
  if(b.permission_mode==='bypassPermissions'&&current.permission_mode!=='bypassPermissions'&&!confirmed){setBypassConfirm({id:current.id,revision:current.revision});return false;}
  if(settingsPending){setError('上次设置结果待确认，请先点击重试；没有发送任务。');return false;}
  const body={revision:current.revision,operation_id:crypto.randomUUID(),...b,...(confirmed?{bypass_confirmed:true}:{})};
  settingsRequest.current={id:current.id,body};localStorage.setItem('pa.chat.settings.pending.'+current.id,JSON.stringify(settingsRequest.current));return applySettings();
 }
 async function applySettings(){
  const request=settingsRequest.current;if(!request||settingsBusy)return false;const {id,body}=request;
  setSettingsBusy(true);setError('');try{
   const result=await api(`/claude-chat/${id}/settings`,body),saved=result.session as ChatSession;
   localStorage.removeItem('pa.chat.settings.pending.'+id);
   if(activeRef.current===id){settingsRequest.current=null;setSettingsPending(false);setSnap(v=>v&&v.session.id===id?{...v,session:saved,metadata:{...v.metadata,model:saved.model,effort:saved.effort,permissionMode:saved.permission_mode,settingsAcknowledged:true}}:v);setSessions(v=>v.map(x=>x.id===id?saved:x));setNotice('当前会话：'+saved.effort+' · '+modeLabels[saved.permission_mode]+'；设置已保存，没有发送任务。');await reload(id).catch(()=>{});}
   await refreshLists().catch(()=>{});return true;
  }catch(e:any){if(activeRef.current===id){setError(e.message);if(e.status&&e.status<500){settingsRequest.current=null;setSettingsPending(false);localStorage.removeItem('pa.chat.settings.pending.'+id);}else setSettingsPending(true);}return false;}
  finally{setSettingsBusy(false);}
 }
 async function confirmBypass(){
  const target=bypassConfirm;if(!target||target.id!==activeRef.current||current?.revision!==target.revision){setBypassConfirm(null);setError('会话设置已经变化，请重新选择权限模式。');return;}
  const ok=await configure({permission_mode:'bypassPermissions'},true);if(ok){setBypassConfirm(null);setPanel('');if(draft.trim()==='/permissions bypassPermissions')changeDraft('');}
 }

 async function openInfo(kind:'mcp'|'context'|'usage'|'tasks'|'files'|'commands',path?:string){setPanel(kind);setPanelData(null);setCommandSearch('');if(!active)return;try{if(kind==='files')setPanelData(await api(`/claude-chat/${active}/files?path=${encodeURIComponent(path||'.')}`));if(kind==='mcp'||kind==='context')setPanelData((await api(`/claude-chat/${active}/info?kind=${kind}`)).data);if(kind==='commands'){const m=await api<ChatMetadata>(`/claude-chat/${active}/metadata`);setSnap(v=>v?{...v,metadata:m}:v);}}catch(e:any){setError(e.message);setPanelData({error:e.message});}}
 const openRewind=useCallback((messageId?:string)=>{setPanel('');setHistorySelection({messageId});},[]);
 const openVersion=useCallback((versionId:string)=>setHistorySelection({versionId}),[]);
 async function historyChanged(restoredDraft?:string,note?:string){setHistorySelection(null);outbox.current=null;localStorage.removeItem('pa.chat.outbox.'+active);++snapshotVersion.current;pending.current=[];clearAttachments(active);if(restoredDraft!==undefined)changeDraft(restoredDraft);await reload(active);await refreshLists();setNotice(note||(restoredDraft!==undefined?'已回退，原文已放入输入框；没有自动发送':'历史操作已完成；没有重新执行任务'));}
 const commonCommands=[{name:'effort',label:'推理强度',description:'low / medium / high / xhigh / max / ultracode',action:()=>setPanel('effort')},{name:'rewind',label:'回退 / 编辑历史消息',description:'原生对话回退、文件检查点与历史版本',action:()=>openRewind()},{name:'capabilities',label:'原生功能覆盖',description:'查看已适配、部分适配和未适配的功能',action:()=>setPanel('capabilities')}, {name:'help',label:'功能与命令',description:'搜索命令，不用记快捷键',action:()=>void openInfo('commands')},{name:'model',label:'选择模型',description:'选择当前会话的模型',action:()=>{setCustomModel(current?.model||'');setPanel('model');}},{name:'plan',label:'先规划',description:'切换 Claude 原生 Plan 模式',action:()=>{setPanel('');void configure({permission_mode:'plan'});}},{name:'permissions',label:'权限模式',description:'六种原生模式，包括 dontAsk 与 bypassPermissions',action:()=>setPanel('mode')},{name:'mcp',label:'MCP 连接状态',description:'查看原生工具连接结果',action:()=>void openInfo('mcp')},{name:'context',label:'上下文用量',description:'读取原生上下文信息',action:()=>void openInfo('context')},{name:'tasks',label:'后台任务',description:'查看和停止指定后台任务',action:()=>void openInfo('tasks')},{name:'usage',label:'本轮用量',description:'显示原生执行回执中的费用',action:()=>void openInfo('usage')},{name:'files',label:'工作区文件',description:'查看、下载或引用文件',action:()=>void openInfo('files')},{name:'clear',label:'新建对话',description:'新开聊天，保留原来的历史',action:()=>{setPanel('');void create();}}];
 async function submit(e?:React.FormEvent){e?.preventDefault();if(!active||(!draft.trim()&&!attachments.length)||sendLock.current||uploadsBusy()||running||settingsBusy||settingsPending||current?.archived)return;const command=draft.trim().match(/^\/([a-z-]+)$/)?.[1],common=commonCommands.find(c=>c.name===command);if(common){common.action();changeDraft('');return;}
  const setting=nativeSettingCommand(draft);if(setting?.kind==='permissions'&&setting.value==='bypassPermissions'){const ok=await configure({permission_mode:'bypassPermissions'});if(ok)changeDraft('');return;}
  if(profileUnavailable){setError('当前会话原上游已不可用，请先在下方选择可用上游；输入已保留。');return;}
  sendLock.current=true;setSending(true);setError('');const id=active,payload=outbox.current||{operation_id:crypto.randomUUID(),message:inputMessage(draft,!!attachments.length),attachments:attachments.map(a=>a.id)};outbox.current=payload;localStorage.setItem('pa.chat.outbox.'+id,JSON.stringify(payload));
  try{const receipt=await api(`/claude-chat/${id}/send`,payload);localStorage.removeItem('pa.chat.outbox.'+id);if(receipt.control&&receipt.session){setSessions(v=>v.map(s=>s.id===id?receipt.session:s));if(activeRef.current===id){setSnap(v=>v&&v.session.id===id?{...v,session:receipt.session}:v);setNotice(receipt.notice||'设置已保存');}}else clearAttachments(id);if(activeRef.current===id){outbox.current=null;changeDraft('');bottom.current=true;await reload(id);}void refreshLists().catch(()=>{});}catch(e:any){if(activeRef.current===id)setError(e.message);if(e.status&&e.status<500){if(activeRef.current===id)outbox.current=null;localStorage.removeItem('pa.chat.outbox.'+id);}}finally{sendLock.current=false;setSending(false);}}
 async function stop(){if(!active||sending)return;setSending(true);try{await api(`/claude-chat/${active}/stop`,{operation_id:crypto.randomUUID()});await reload(active);}catch(e:any){setError(e.message);}finally{setSending(false);}}
 async function upload(list:FileList|File[]|null){if(list?.length&&!attachmentBlocked)setError('');try{await uploadAttachments(list);}finally{if(file.current)file.current.value='';}}
 async function sessionAction(action:SessionAction,s:ChatSession){
  if(action==='rename'||action==='delete'){setSessionDialog({kind:action,session:s});return;}
  if(action!=='archive'&&action!=='restore')return;
  try{const updated=await api<ChatSession>(`/claude-chat/${s.id}`,{revision:s.revision,archived:action==='archive'},'PATCH');setSessions(v=>v.map(x=>x.id===updated.id?updated:x));if(activeRef.current===s.id){setSnap(v=>v&&v.session.id===s.id?{...v,session:updated}:v);select(updated);}await refreshLists();if(activeRef.current===s.id)await reload(s.id);setNotice(action==='archive'?'会话已归档，历史与附件保留':'会话已恢复，可以继续');}catch(e:any){setError(e.message);}
 }
 async function saveName(){const target=renameTarget||current;if(!target||!rename.trim()||settingsBusy)return;setSettingsBusy(true);try{await api(`/claude-chat/${target.id}`,{revision:target.revision,title:rename.trim()},'PATCH');await refreshLists();if(activeRef.current===target.id)await reload(target.id);setPanel('');setRenameTarget(null);}catch(e:any){setError(e.message);}finally{setSettingsBusy(false);}}
 async function older(){if(!snap?.messages.length)return;const h=scroll.current?.scrollHeight||0,top=scroll.current?.scrollTop||0;try{const d=await api(`/claude-chat/${active}/messages?before=${snap.messages[0].at}`);bottom.current=false;setSnap(v=>v?{...v,messages:[...d.messages.filter((m:any)=>!v.messages.some(x=>x.id===m.id)),...v.messages],hasMore:d.hasMore}:v);requestAnimationFrame(()=>{if(scroll.current)scroll.current.scrollTop=top+scroll.current.scrollHeight-h;});}catch(e:any){setError(e.message);}}
 const {groups,counts}=sidebarSessions(sessions,workspaces,archived,search);
 const sidebarActivity=(s:ChatSession)=>{const task=activeRuns.find(r=>r.session_id===s.id);return task?{label:task.state==='waiting'?'待确认':task.state==='stopping'?'停止中':'执行中',state:task.state,tone:task.state==='waiting'?'attention':'working'}:s.id===active&&background>0?{label:'后台执行中',state:'running',tone:'working'}:null;};
 if(auth==='loading')return <div className="loading-page">正在连接 Mac…</div>;
 if(auth==='unreachable')return <div className="loading-page"><p>{bootError}</p><button className="outline" onClick={()=>void boot()}>重新连接</button></div>;
 if(auth==='unpaired')return <PairScreen api={api} onPaired={()=>void boot()} initialError={bootError}/>;
 return <div className={'cc-app chat-shell'+(sidebar?' cc-sidebar-open sidebar-open':'')+(collapsed?' cc-sidebar-collapsed sidebar-collapsed':'')}>
  {sidebar&&<button className="cc-backdrop sidebar-backdrop" aria-label="关闭 Claude 会话列表" onClick={()=>setSidebar(false)}/>}
  <AppSidebar engine="claude" open={sidebar} collapsed={collapsed} onClose={()=>setSidebar(false)} onNew={()=>showWorkspaceDialog()} query={search} onQuery={setSearch} archived={archived} onArchived={value=>{setSearch('');setArchived(value);}} counts={counts} onAddWorkspace={()=>showWorkspaceDialog(true)} connected={connected} onSettings={()=>setPanel('settings')}>
   <WorkspaceSessionTree engine="claude" groups={groups} active={active} query={search} archived={archived} activity={sidebarActivity} onCreate={id=>void create(id)} onManage={setWorkspaceAction} renderSession={s=><SidebarRow id={s.id} title={s.title} selected={active===s.id} activity={sidebarActivity(s)} onSelect={()=>select(s)}><SessionMenu session={s} running={!!sidebarActivity(s)} onAction={(action,session)=>void sessionAction(action,session)}/></SidebarRow>}/>
  </AppSidebar>
  <main className="cc-main"><header className="cc-header"><button className="cc-mobile cc-icon" aria-label="打开 Claude 会话列表" onClick={()=>setSidebar(true)}><Menu size={21}/></button><button className="cc-desktop cc-icon" aria-label="收起或展开会话列表" onClick={()=>{localStorage.setItem('pa.sidebarCollapsed',collapsed?'0':'1');setCollapsed(!collapsed);}}><Menu size={19}/></button><div className="cc-title"><button onClick={()=>{if(current){setRenameTarget(current);setRename(current.title);setPanel('rename');}}}><span className="cc-title-text">{current?.title||'Claude'}</span><ChevronDown size={13}/></button><span className="header-engine-badge" aria-hidden="true"><EngineMark engine="claude" size={15}/></span><span className="workspace-context" title={ws?.path}>{ws?.name||'选择侧边栏中的会话'}</span></div><ConnectionStatus state={connection} onRetry={()=>syncController.current?.resume()}/><button className="cc-icon" aria-label="Claude 功能与命令" title="功能与命令" onClick={()=>void openInfo('commands')}><Command size={18}/></button><button className="cc-icon" aria-label="Claude 文件" title="文件" disabled={!active} onClick={()=>void openInfo('files')}><FolderOpen size={18}/></button><AppearanceButton className="cc-icon topbar-theme-button" label="外观配色" iconSize={18}/><button className="cc-icon" aria-label="Claude 设置" title="连接与设置" onClick={()=>setPanel('settings')}><Settings2 size={19}/></button>{current&&<SessionMenu session={current} header running={running||background>0} onAction={(action,s)=>void sessionAction(action,s)}/>}</header>
   {notice&&<div className="cc-banner cc-notice" role="status"><span>{notice}</span><button aria-label="关闭操作提示" onClick={()=>setNotice('')}><X size={16}/></button></div>}
   {settingsPending&&<div className="cc-banner" role="status"><span>设置回执尚未确认；不会自动重发任务。</span><button disabled={settingsBusy} onClick={()=>void applySettings()}>重试设置确认</button></div>}
   {profileUnavailable&&<div className="cc-banner" role="status"><span>原上游 <strong>{current?.profile_name||'未配置'}</strong> 当前不可用，请在下方选择可用上游后再继续对话；历史记录完整保留。</span>{!profiles.some(p=>p.hasKey)&&<button type="button" onClick={()=>setPanel('settings')}>配置上游</button>}</div>}
   {snap?.metadata.settingsWarning&&<div className="cc-banner" role="status">{snap.metadata.settingsWarning}</div>}
   {current?.permission_mode==='bypassPermissions'&&<div className="cc-mode-notice" role="status">bypassPermissions 已启用 · 本会话跳过常规工具确认<button onClick={()=>void configure({permission_mode:'default'})} disabled={running||settingsBusy}>恢复标准确认</button></div>}
   {error&&<div className="cc-banner" role="alert"><span>{error}</span><button aria-label="关闭错误提示" onClick={()=>setError('')}><X size={16}/></button></div>}
   <div className="cc-scroll" ref={scroll} onScroll={()=>{const el=scroll.current!;bottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;setAtBottom(bottom.current);}}><div className="cc-conversation">
    {!active?<section className="cc-welcome"><div className="engine-welcome-badge"><EngineMark engine="claude" size={26}/></div><h1>直接说，交给 Claude。</h1><p>Mac 原生执行，跨端随时继续。<br/>会话与 Pi、Antigravity 独立，项目目录共用。</p><label>连接配置<select aria-label="Claude 默认连接" value={newProfile} onChange={e=>setNewProfile(e.target.value)}><option value="" disabled>选择连接</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button className="cc-primary" onClick={()=>void create()}><Plus size={16}/>开始对话</button></section>:!snap?<div className="cc-loading"><LoaderCircle className="spin"/>正在读取会话…</div>:<>
     {!!snap.session.archived&&<div className="cc-archive-notice"><span>已归档 · 历史与附件保留，不会执行任务</span><button type="button" className="cc-secondary" aria-label="恢复 Claude 会话" onClick={()=>void sessionAction('restore',snap.session)}>恢复并继续</button></div>}
     {snap.hasMore&&<button className="cc-load-more" onClick={()=>void older()}>加载更早的记录</button>}
     {!snap.messages.length&&<section className="cc-welcome"><div className="engine-welcome-badge"><EngineMark engine="claude" size={26}/></div><h1>从这里继续。</h1><p>Mac 原生执行，跨端随时继续。<br/>需要确认时，直接在对话里选择。</p></section>}
     {!snap.messages.some(m=>m.role==='user')&&<ClaudeVersionControls versions={snap.historyVersions||[]} onSelect={openVersion} disabled={running||!!current?.archived}/>}
     <ClaudeMessages messages={snap.messages} run={snap.run} sessionId={active} onRewind={openRewind} onVersion={openVersion} versions={snap.historyVersions} disabled={running||background>0||!!current?.archived}/>
     {snap.approvals.filter(a=>a.state==='pending').map(a=><ClaudeApproval key={a.id} approval={a} sessionId={active} api={api}/>)}
     {snap.run?.error&&<div className="cc-run-error"><strong>{snap.run.state==='cancelled'?'已停止':'本轮没有成功完成'}</strong><p>{snap.run.error}</p><small>已有操作和原生历史保留，不会自动重做任务。</small></div>}
     {snap.run&&!running&&<RunFinish run={snap.run} background={background} onRecords={()=>setPanel('records')}/>}
    </>}
   </div></div>
   {!atBottom&&<button className="cc-jump" aria-label="回到最新消息" onClick={()=>{bottom.current=true;scroll.current?.scrollTo({top:scroll.current.scrollHeight,behavior:'smooth'});}}><ArrowDown size={17}/></button>}
   {active&&<footer className="cc-composer-wrap"><ClaudeRunStatus run={snap?.run||null} connected={connected} background={background} archived={!!current?.archived}/><form className="cc-composer" onSubmit={submit} onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}} onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();void upload(e.dataTransfer.files);}}}>
    {(attachments.length>0||uploading)&&<div className="cc-attachments" aria-label="待发送附件">{attachments.map(a=><span key={a.id}>{a.mime.startsWith('image/')&&<img src={`/api/claude-chat/${active}/uploads/${a.id}`} alt={'待发送图片：'+a.name}/>}{a.name}<button type="button" aria-label={'移除 '+a.name} disabled={attachmentBlocked} onClick={()=>removeAttachment(a.id)}><X size={12}/></button></span>)}{uploading&&<span className="cc-upload-progress" role="status"><LoaderCircle size={14} className="spin"/>正在上传附件…</span>}</div>}
    <textarea ref={input} rows={1} aria-label="发送给 Claude 的消息" placeholder={current?.archived?'恢复归档后继续':running?'可以先写好下一条，结束后发送…':'交给 Claude 做点什么…'} value={draft} onChange={e=>changeDraft(e.target.value)} onPaste={e=>{const images=clipboardImages(e.clipboardData);if(images.length){e.preventDefault();void upload(images);}}} disabled={!!current?.archived} readOnly={sending||!!outbox.current} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&matchMedia('(min-width:701px)').matches){e.preventDefault();void submit();}}}/>
    <div className="cc-composer-bottom"><button type="button" className="cc-icon cc-function-button" aria-label="打开 Claude 命令面板" onClick={()=>void openInfo('commands')}><Settings2 size={17}/><span>功能</span></button><button className="cc-icon" type="button" aria-label="上传 Claude 聊天附件" disabled={uploading||attachmentBlocked} onClick={()=>file.current?.click()}>{uploading?<LoaderCircle size={18} className="spin"/>:<Paperclip size={18}/>}</button><span/>{running?<button type="button" className="cc-send is-stop" aria-label="停止 Claude 当前任务" disabled={sending} onClick={()=>void stop()}><Square size={16} fill="currentColor"/></button>:<button className="cc-send" type="submit" aria-label="发送 Claude 消息" disabled={(!draft.trim()&&!attachments.length)||sending||uploading||settingsBusy||settingsPending||profileUnavailable||!!current?.archived}>{sending?<LoaderCircle className="spin" size={18}/>:<ArrowUp size={20}/>}</button>}</div>
   </form><ComposerSelectors columns={4} className="cc-selectors">
    <InlineSelect label="Claude 上游" display={activeProfile?activeProfile.name+(!activeProfile.hasKey?'（需补充密钥）':''):profilesLoaded&&current?(current.profile_name||'原上游')+'（不可用）':current?.profile_name||'上游'} disabled={running||settingsBusy||settingsPending||!profiles.some(p=>p.hasKey)} value={current?.profile_id||profile} onChange={e=>void configure({profile_id:e.target.value})}>{current&&!activeProfile&&<option value={current.profile_id} disabled>{(current.profile_name||'原上游')+'（当前不可用）'}</option>}{profiles.map(p=><option key={p.id} value={p.id} disabled={!p.hasKey}>{p.name}{!p.hasKey?'（需补充密钥）':''}</option>)}</InlineSelect>
    <InlineSelect label="Claude 模型" display={chosenModel?.displayName||current?.model||'默认模型'} disabled={running||settingsBusy||settingsPending||profileUnavailable} value={current?.model||''} onChange={e=>{if(e.target.value==='__custom'){setCustomModel(current?.model||'');setPanel('model');}else void configure({model:e.target.value});}}><option value="">上游默认模型</option>{current?.model&&!snap?.metadata.models.some(m=>m.value===current.model)&&<option value={current.model}>{current.model}</option>}{snap?.metadata.models.map(m=><option key={m.value} value={m.value}>{m.displayName||m.value}</option>)}<option value="__custom">自定义模型…</option></InlineSelect>
    <InlineSelect label="Claude 推理强度" display={current?.effort||'high'} disabled={!current||running||background>0||settingsBusy||settingsPending||profileUnavailable} value={current?.effort||'high'} onChange={e=>void configure({effort:e.target.value})}>{effortChoices.map(l=><option key={l} value={l} disabled={!!effortReason(l)} title={effortReason(l)}>{effortLabels[l]}{effortReason(l)?'（当前不可用）':''}</option>)}</InlineSelect>
    <InlineSelect label="Claude 执行模式" display={modeLabels[current?.permission_mode||'default']} disabled={!current||running||background>0||settingsBusy||settingsPending||profileUnavailable} value={current?.permission_mode||'default'} onChange={e=>void configure({permission_mode:e.target.value})}>{modes.map(([key,label])=><option key={key} value={key} disabled={key==='auto'&&chosenModel?.supportsAutoMode===false} title={permissionDescriptions[key]}>{key} · {label}</option>)}</InlineSelect>
   </ComposerSelectors><input hidden ref={file} type="file" multiple onChange={e=>void upload(e.target.files)}/></footer>}
  </main>
  {historySelection&&current&&<ClaudeHistoryDialog key={active+JSON.stringify(historySelection)} session={current} selection={historySelection} api={api} onClose={()=>setHistorySelection(null)} onChanged={(draft,note)=>void historyChanged(draft,note).catch(e=>setError(e.message))}/>}
  {panel==='records'&&snap&&<ClaudeRunRecords snapshot={snap} onClose={()=>setPanel('')}/>}
  {panel==='capabilities'&&<Modal title="Claude 原生功能覆盖" onClose={()=>setPanel('')} className="cc-dialog"><div className="cc-capabilities">{claudeCapabilities.map(item=><section key={item.name}><strong>{item.name}</strong><span>{item.status}</span><p>{item.detail}</p></section>)}</div></Modal>}
  {sessionDialog&&<SessionActionDialog key={sessionDialog.kind+sessionDialog.session.id} selection={sessionDialog} basePath="/claude-chat" api={api} onClose={()=>setSessionDialog(null)} onUpdated={s=>{setSessionDialog(null);setSessions(v=>v.map(x=>x.id===s.id?s:x));setSnap(v=>v&&v.session.id===s.id&&v.session.revision<=s.revision?{...v,session:s}:v);if(activeRef.current===s.id)void reload(s.id).catch(()=>{});void refreshLists().catch(()=>{});setNotice('会话名称已更新');}} onDeleted={r=>{setSessionDialog(null);removal.current(r.id);void refreshLists().catch(()=>{});setNotice(r.cleanup?.complete?'会话及独有的原生历史、附件已删除':`会话记录已删除，${r.cleanup?.pendingFiles||0} 项本地数据待清理`);}}/>}
  {panel==='commands'&&<Modal title="Claude 功能与命令" onClose={()=>setPanel('')} className="cc-dialog cc-command-dialog"><input className="cc-command-search" aria-label="搜索 Claude 命令" autoFocus placeholder="搜索中文功能或 /命令" value={commandSearch} onChange={e=>setCommandSearch(e.target.value)}/><div className="cc-command-list">{commonCommands.filter(c=>(c.name+c.label+c.description).toLowerCase().includes(commandSearch.toLowerCase())).map(c=><button key={c.name} disabled={!active&&c.name!=='clear'&&c.name!=='help'&&c.name!=='capabilities'} onClick={c.action}><span><strong>{c.label}</strong><small>{c.description}</small></span><code>/{c.name}</code></button>)}{snap?.metadata.commands.filter(c=>!commonCommands.some(x=>x.name===c.name)&&(c.name+(nativeLabels[c.name]||'')+c.description).toLowerCase().includes(commandSearch.toLowerCase())).map(c=><button key={c.name} onClick={()=>{changeDraft('/'+c.name+(c.argumentHint?' ':''));setPanel('');input.current?.focus();}}><span><strong>{nativeLabels[c.name]||'/'+c.name}</strong><small>{c.description||'当前 Claude 提供的原生命令'}</small></span><code>/{c.name}</code></button>)}</div><p className="cc-muted">原生命令由当前 Claude 动态提供。选择后可填写参数，再直接发送。</p></Modal>}
  {panel==='settings'&&<ClaudeConnectionsDialog api={api} onClose={()=>setPanel('')} onChanged={()=>void refreshLists().then(d=>{setNewProfile(d.defaultProfileId);if(active)void reload(active).catch(()=>{});})}/>}
  {workspaceAction&&<WorkspaceActionDialog key={workspaceAction.kind+workspaceAction.workspace.id} selection={workspaceAction} api={api} onClose={()=>setWorkspaceAction(null)} onRenamed={w=>{setWorkspaceAction(null);setWorkspaces(v=>v.map(x=>x.id===w.id?w:x));setSnap(v=>v&&v.workspace.id===w.id?{...v,workspace:w}:v);void refreshLists().catch(()=>{});setNotice('工作区名称已更新');}} onDeleted={r=>{setWorkspaceAction(null);workspaceRemoval.current(r);setNotice(r.cleanup.complete?'工作区已删除，Mac 项目文件保留':`工作区已移除，${r.cleanup.pendingFiles} 项本地历史待清理；项目文件保留`);}}/>}
  {panel==='workspace'&&<WorkspaceDialog key={workspaceAdd?'add':'create'} initialAdd={workspaceAdd} api={api} workspaces={workspaces} currentId={ws?.id} onChoose={id=>void create(id)} onClose={()=>setPanel('')} onAdded={()=>void refreshLists().catch(()=>{})}/>}
  {panel==='rename'&&<Modal title="会话名称" onClose={()=>setPanel('')} className="cc-dialog"><form onSubmit={e=>{e.preventDefault();void saveName();}}><input aria-label="Claude 聊天名称" value={rename} onChange={e=>setRename(e.target.value)} required/><button className="cc-primary">保存</button></form></Modal>}
  {panel==='mode'&&<Modal title="Claude 原生权限模式" onClose={()=>setPanel('')} className="cc-dialog"><div className="cc-command-list">{modes.map(([value,label])=><button key={value} disabled={running||settingsBusy||settingsPending||value==='auto'&&chosenModel?.supportsAutoMode===false} onClick={()=>void configure({permission_mode:value}).then(ok=>{if(ok)setPanel('');})}><span><strong>{value} · {label}</strong><small>{permissionDescriptions[value]}</small></span>{current?.permission_mode===value&&<span>当前</span>}</button>)}</div></Modal>}
  {panel==='effort'&&<Modal title="Claude 原生推理设置" onClose={()=>setPanel('')} className="cc-dialog"><div className="cc-command-list">{effortChoices.map(value=><button key={value} disabled={running||settingsBusy||settingsPending||!!effortReason(value)} onClick={()=>void configure({effort:value}).then(ok=>{if(ok)setPanel('');})}><span><strong>{effortLabels[value]}</strong><small>{effortReason(value)||(value==='ultracode'?'当前安装版本：xhigh 推理并启用原生动态工作流，不改变权限模式。':'明确保存到当前会话，重连和进程重建后保留。')}</small></span>{current?.effort===value&&<span>当前</span>}</button>)}</div></Modal>}
  {bypassConfirm&&<Modal title="启用 bypassPermissions？" onClose={()=>{if(!settingsBusy)setBypassConfirm(null);}} busy={settingsBusy} className="cc-dialog"><p className="modal-description">仅在当前会话跳过 Claude 的常规工具权限确认。模型可能直接改文件、执行命令和访问网络，已有操作不会自动回滚；这不是沙箱。原生组织策略与 Mac 系统权限仍然适用。</p><p className="modal-description">不会改成所有会话的默认模式，也不会自动发送任务。</p><div className="modal-actions"><button className="outline" disabled={settingsBusy} onClick={()=>setBypassConfirm(null)}>取消</button><button className="danger-button" disabled={settingsBusy} onClick={()=>void confirmBypass()}>确认启用（仅本会话）</button></div></Modal>}

  {panel==='model'&&<Modal title="选择 Claude 模型" onClose={()=>setPanel('')} className="cc-dialog"><p>当前连接支持的模型以原生 Claude 与网关实际返回为准。</p><form onSubmit={e=>{e.preventDefault();void configure({model:customModel}).then(ok=>{if(ok)setPanel('');});}}><input aria-label="Claude 模型 ID" list="cc-models" value={customModel} onChange={e=>setCustomModel(e.target.value)} placeholder="模型 ID 或别名"/><datalist id="cc-models">{snap?.metadata.models.map(m=><option key={m.value} value={m.value}>{m.displayName}</option>)}</datalist><button className="cc-primary" disabled={running||settingsBusy}>应用到本会话</button></form></Modal>}
  {['files','tasks','mcp','context','usage'].includes(panel)&&<Modal title={({files:'工作区文件',tasks:'后台任务',mcp:'MCP 连接',context:'上下文',usage:'执行用量'} as Record<string,string>)[panel]||''} onClose={()=>setPanel('')} wide className="cc-dialog">
   {panel==='tasks'?<ClaudeBackgroundTasks tasks={snap?.tasks||[]} session={active} api={api} onChanged={()=>{const id=active;void api<ChatSnapshot>('/claude-chat/'+id+'/snapshot').then(value=>{if(activeRef.current===id)setSnap(previous=>!previous||previous.cursor<=value.cursor?value:previous);}).catch(e=>setError(e.message));}}/>:panel==='usage'?<><p>当前原生会话：{snap?.session.native_id||'尚未开始'}</p><p>本轮 API 费用：{snap?.run?.cost==null?'暂无原生费用回执':'$'+snap.run.cost.toFixed(5)}</p><p className="cc-muted">不把订阅额度与 API 费用混为一谈。</p></>:panel==='files'?panelData?.entries?<><button className="cc-secondary" onClick={()=>void openInfo('files')}>工作区根目录</button><p className="cc-file-path">{panelData.path}</p>{panelData.entries.map((f:any)=><div className="cc-file-row" key={f.path}>{f.directory?<button onClick={()=>void openInfo('files',f.path)}><FolderOpen size={16}/>{f.name}</button>:<><a href={`/api/claude-chat/${active}/file?path=${encodeURIComponent(f.path)}`} target="_blank" rel="noopener noreferrer"><FileText size={16}/>{f.name}</a><button onClick={()=>{changeDraft(draft+(draft?'\n':'')+JSON.stringify(f.path));setPanel('');input.current?.focus();}}>引用</button></>}</div>)}</>:<p>{panelData?.error||'正在读取…'}</p>:panel==='mcp'&&Array.isArray(panelData)?panelData.length?panelData.map((m:any)=><div className="cc-task" key={m.name}><strong>{m.name}</strong><p>{m.status}</p></div>):<p>当前会话没有已配置的 MCP。</p>:<pre className="cc-info">{panelData?JSON.stringify(panelData,null,2):'正在读取原生状态…'}</pre>}
  </Modal>}
 </div>;
}
