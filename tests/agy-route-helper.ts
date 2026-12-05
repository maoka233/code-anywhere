import {randomUUID} from 'node:crypto';import {mkdtempSync,mkdirSync,rmSync,writeFileSync,realpathSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import {FakeRpc} from './helpers.js';import {FakeChatDriver} from './claude-chat-helper.js';import {FakeAgyDriver} from './agy-helper.js';import {FakeNativeAgyHistory,historyStep,answerStep} from './agy-history-helper.js';
import type {AgyNativeTransferRequest} from '../server/agy-native-transfer.js';
export const waitFor=async(check:()=>boolean,ms=4000)=>{const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('fixture wait timed out');await new Promise(r=>setTimeout(r,5));}};
export async function routeFixture(options:{port?:number;listen?:boolean;root?:string}={}){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'pa-agy-route-'))),project=join(dir,'project');mkdirSync(project);writeFileSync(join(project,'owner.txt'),'keep existing operations');
 const drivers:FakeAgyDriver[]=[],native=new FakeNativeAgyHistory(),transfers:AgyNativeTransferRequest[]=[];const control:{gate?:Promise<void>;transferGate?:Promise<void>;failure?:string;wrongInit?:boolean;transferFailure?:boolean}={};
 const ctx=await createApp({dataDir:join(dir,'data'),root:options.root||process.cwd(),port:options.port||4487},(_c,_w,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>{
  const d=new FakeAgyDriver(c);drivers.push(d);const gate=control.gate,failure=control.failure,wrong=control.wrongInit;
  d.ready=(async()=>{await gate;if(failure)throw Error(failure);if(!d.alive)throw Error('fixture cancelled');const nativeId=wrong?randomUUID():d.nativeId;d.initialized=true;c.onEvent({event:'init',conversation_id:nativeId,init:{model:c.session.model,tools:['view_file']}});return {version:'1.2.17-fixture',efforts:[],nativeId};})();return d;
 });
 ctx.agyChats.history.native=native.factory;
 ctx.agyChats.nativeTransfer=async r=>{transfers.push(r);await control.transferGate;if(control.transferFailure)throw Error('fixture native target context mismatch');const source=native.values.get(r.nativeId);if(!source)throw Error('fixture missing source');const n=randomUUID();native.seed(n,[...source.steps,{type:'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',systemMessage:{text:'native fork notice'}}]);const t=native.values.get(n)!;return {nativeId:n,sourceNativeId:source.id,sourceFingerprint:source.fingerprint,fingerprint:t.fingerprint,steps:t.steps.length};};
 const now=Date.now(),a=randomUUID(),b=randomUUID();
 for(const [id,models] of [[a,['claude-opus-4-6-thinking','shared-model']],[b,['claude-opus-5-5-high','shared-model']]] as Array<[string,string[]]>){ctx.store.exec('INSERT INTO agy_accounts VALUES(?,?,?,?,?,?,?,?,?)',id,id===a?'Opus 4.6 account':'Opus 5.5 account',null,null,1,id===a?10:20,'ready','{}',now);ctx.store.exec('INSERT INTO agy_account_observations VALUES(?,?)',id,JSON.stringify({models:models.map(value=>({value,label:value})),lastSuccessAt:now,nextRefreshAt:now+600000}));}
 const wid=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',wid,'Route fixture',project,now);const session=ctx.agyChats.create({id:randomUUID(),workspace_id:wid,title:'模型切换验收'});
 await ctx.agyChats.update(session.id,{revision:1,model:'claude-opus-4-6-thinking'});
 await ctx.agyChats.send(session.id,{operation_id:randomUUID(),message:'原始任务，已完成工具操作'});drivers[0].text('已完成的结果');drivers[0].result();const source=ctx.agyChats.row(session.id).native_id!;native.seed(source,[historyStep('原始任务，已完成工具操作'),answerStep('已完成的结果')]);
 const origin='http://127.0.0.1:'+(options.port||4487),pair=newPairCode(ctx.store,ctx.config);const paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:pair.code}});const cookie=paired.cookies[0],headers={origin,cookie:cookie.name+'='+cookie.value};
 if(options.listen)await ctx.app.listen({host:'127.0.0.1',port:options.port||4487});
 const select=async(model='claude-opus-5-5-high')=>ctx.agyChats.update(session.id,{revision:ctx.agyChats.row(session.id).revision,model});
 return {...ctx,dir,project,drivers,native,transfers,control,a,b,source,session,origin,cookie,headers,select,
  send:(message='切换后的新问题',operation_id=randomUUID())=>ctx.agyChats.send(session.id,{operation_id,message}),
  async cleanup(){control.gate=undefined;control.transferGate=undefined;await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}
