import {randomUUID} from 'node:crypto';import {join} from 'node:path';import {mkdirSync,writeFileSync,readFileSync,existsSync,unlinkSync} from 'node:fs';
import {historyFixture,historyStep,answerStep} from './agy-history-helper.js';
import {nativeAgyFingerprint,type NativeAgyHistoryFactory,type NativeAgyRevertPreview} from '../server/agy-native-history.js';
import type {UndoArchiveManifest,UndoArchiveStore} from '../server/agy-native-undo-backup.js';
import {AgyNativeUndo} from '../server/agy-native-undo.js';
export async function nativeUndoFixture(options:Parameters<typeof historyFixture>[0]={}){
 const f=await historyFixture(options),file=join(f.project,'fixture.txt');writeFileSync(file,'AFTER\n');const mem=new Map<string,UndoArchiveManifest>();let mutations=0,restores=0,captures=0,afterAction=false;
 const flags={failBefore:false,throwAfter:false,corrupt:false,readAfterFails:false,closeFails:false,gate:undefined as Promise<void>|undefined,captureChanged:false};
 const raw:NativeAgyRevertPreview={codeEditPreviews:[{fileUri:new URL('file://'+file).href,actionType:'CODE_REVERT_ACTION_TYPE_MODIFY',diff:{lines:[{text:'AFTER',type:'UNIFIED_DIFF_LINE_TYPE_DELETE'},{text:'BEFORE',type:'UNIFIED_DIFF_LINE_TYPE_INSERT'},{type:'UNIFIED_DIFF_LINE_TYPE_UNCHANGED'}]}}]};
 const originalFactory=f.native.factory;
 const factory:NativeAgyHistoryFactory=async ctx=>{const c=await originalFactory(ctx);return {...c,
  read:async id=>{if(flags.readAfterFails&&afterAction)throw Error('fixture lost read');return c.read(id);},
  previewRevert:async()=>structuredClone(raw),
  revertInPlace:async(source,index,conversationOnly)=>{mutations++;if(flags.gate)await flags.gate;if(flags.failBefore)throw Error('fixture rejected revert');const steps=source.steps.slice(0,index+1);if(flags.corrupt&&steps.length)steps[0]=historyStep('CORRUPTED');f.native.seed(source.id,steps);if(!conversationOnly)writeFileSync(file,'BEFORE\n');afterAction=true;if(flags.throwAfter)throw Error('fixture lost mutation receipt');return {metadata:conversationOnly?{}:{revertedUris:[new URL('file://'+file).href]}};},
  close:async()=>{if(flags.closeFails&&afterAction)throw Error('fixture close unconfirmed');await c.close();}
 };};f.agyChats.history.native=factory;
 const archive:UndoArchiveStore={
  capture:async(id,sessionId,members,view,files)=>{captures++;const dir=join(f.dir,'snapshots',id);mkdirSync(dir,{recursive:true});const m:UndoArchiveManifest={id,sessionId,rootId:members[0].id,view:structuredClone(view),members:structuredClone(members),entries:[],files:files.map((item,i)=>{const snapshot=item.before.exists?join(dir,String(i)):undefined;if(snapshot)writeFileSync(snapshot,readFileSync(item.before.path));return {path:item.before.path,exists:item.before.exists,hash:item.before.hash,mode:item.before.mode,snapshot};})};mem.set(id,m);if(flags.captureChanged)writeFileSync(file,'USER CHANGED\n');return structuredClone(m);},
  load:id=>{const m=mem.get(id);if(!m)throw Error('backup absent');return structuredClone(m);},
  restore:async(m,files)=>{restores++;for(const member of m.members)f.native.seed(member.id,member.trajectory.steps,member.trajectory.status);if(files)for(const x of m.files){if(x.exists)writeFileSync(x.path,readFileSync(x.snapshot!));else if(existsSync(x.path))unlinkSync(x.path);}afterAction=false;}
 };f.agyChats.nativeUndo.archive=archive;
 const addSubagent=()=>{const child=randomUUID(),t=f.native.values.get(f.source)!;f.native.seed(child,[historyStep('subagent fixture'),answerStep('child done')]);f.native.seed(f.source,[...t.steps.slice(0,2),{type:'CORTEX_STEP_TYPE_INVOKE_SUBAGENT',invokeSubagent:{results:[{conversationId:child}]}},...t.steps.slice(2)]);return child;};
 const reopen=()=>{const u=new AgyNativeUndo(f.agyChats);u.archive=archive;(f.agyChats as any).nativeUndo=u;return u;};
 const body=(p:any,mode:'conversation'|'conversation-files'='conversation',id=randomUUID())=>({operation_id:id,contract:'native-direct-v1' as const,target:p.point.id,expected_revision:p.revision,mode,...mode==='conversation-files'?{files_confirmed:true}:{}});
 return {...f,file,flags,raw,mem,archive,addSubagent,reopen,body,stats:()=>({mutations,restores,captures}),preview:async(index=1,mode:'conversation'|'conversation-files'='conversation')=>f.agyChats.nativeUndo.preview(f.session.id,f.original.messages[index*2].id,mode),async cleanup(){flags.closeFails=false;flags.readAfterFails=false;await f.cleanup();}};
}
