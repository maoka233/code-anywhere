import {randomUUID} from 'node:crypto';import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createApp} from '../server/app.js';import {newPairCode} from '../server/auth.js';import {FakeRpc} from './helpers.js';import {FakeChatDriver} from './claude-chat-helper.js';import {FakeAgyDriver} from './agy-helper.js';
import {nativeAgyFingerprint,type NativeAgyTrajectory,type NativeAgyStep,type NativeAgyHistoryFactory} from '../server/agy-native-history.js';
export const historyStep=(text:string):NativeAgyStep=>({type:'CORTEX_STEP_TYPE_USER_INPUT',status:'CORTEX_STEP_STATUS_DONE',metadata:{fixture:true},userInput:{items:[{text}],userConfig:{plannerConfig:{planModel:'MODEL_FIXTURE'}}}});
export const answerStep=(text:string):NativeAgyStep=>({type:'CORTEX_STEP_TYPE_PLANNER_RESPONSE',status:'CORTEX_STEP_STATUS_DONE',plannerResponse:{response:text}});
export class FakeNativeAgyHistory {
 values=new Map<string,NativeAgyTrajectory>();opens=0;closes=0;forks=0;rewinds=0;lastInclusive=-1;failFork=false;failRewind=false;corrupt=false;failClose=false;mutateSource=false;gate?:Promise<void>;
 seed(id:string,steps:NativeAgyStep[],status='CASCADE_RUN_STATUS_IDLE'){this.values.set(id,{id,steps:structuredClone(steps),status,fingerprint:nativeAgyFingerprint(steps)});}
 factory:NativeAgyHistoryFactory=async ctx=>{this.opens++;let closed=false;return {
  read:async id=>{if(this.gate)await this.gate;const v=this.values.get(id);if(!v)throw Error('native missing');return structuredClone(v);},
  forkAll:async source=>{this.forks++;if(this.failFork)throw Error('native fork failure');const id=randomUUID();this.seed(id,[...source.steps,{type:'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',systemMessage:{text:'native fork notice'}}]);if(this.mutateSource)this.seed(source.id,[...source.steps,answerStep('external change')]);return id;},
  rewindConversation:async(id,index,source)=>{this.rewinds++;this.lastInclusive=index;if(this.failRewind)throw Error('native rewind failure');const steps=source.steps.slice(0,index+1);if(this.corrupt)steps[0]=historyStep('CORRUPTED');this.seed(id,steps);},
  close:async()=>{if(this.failClose)throw Error('native close unconfirmed');if(!closed){closed=true;this.closes++;}}
 };};
}
export async function historyFixture(options:{dir?:string;root?:string;port?:number;prompts?:string[];listen?:boolean}={}){
 const dir=options.dir||mkdtempSync(join(tmpdir(),'pa-agy-history-')),project=join(dir,'project');mkdirSync(project,{recursive:true});writeFileSync(join(project,'owner-file.txt'),'CURRENT OWNER FILE MUST REMAIN');const drivers:FakeAgyDriver[]=[],native=new FakeNativeAgyHistory();
 const ctx=await createApp({root:options.root||process.cwd(),dataDir:join(dir,'data'),port:options.port||4485},(_c,_w,p)=>new FakeRpc(p),c=>new FakeChatDriver(c),c=>{const d=new FakeAgyDriver(c);drivers.push(d);return d;});ctx.agyChats.history.native=native.factory;
 const workspace=randomUUID();ctx.store.exec('INSERT INTO workspaces VALUES(?,?,?,?)',workspace,'History project',project,Date.now());const session=ctx.agyChats.create({id:randomUUID(),workspace_id:workspace,title:'回退验收'}),prompts=options.prompts||['第一条问题','第二条问题','第三条问题'],steps:NativeAgyStep[]=[];
 for(const text of prompts){await ctx.agyChats.send(session.id,{operation_id:randomUUID(),message:text});drivers.at(-1)!.text('回答：'+text);drivers.at(-1)!.result();steps.push(historyStep(text),answerStep('回答：'+text));}
 const source=ctx.agyChats.row(session.id).native_id!;native.seed(source,steps);const original=ctx.agyChats.snapshot(session.id);
 const origin='http://127.0.0.1:'+(options.port||4485);const code=newPairCode(ctx.store,ctx.config);const paired=await ctx.app.inject({method:'POST',url:'/api/pair',headers:{origin},payload:{code:code.code,name:'History fixture'}});const headers={origin,cookie:paired.cookies[0].name+'='+paired.cookies[0].value};if(options.listen)await ctx.app.listen({host:'127.0.0.1',port:options.port||4485});
 return {...ctx,dir,project,native,drivers,source,session,original,origin,headers,cookie:paired.cookies[0],post:(path:string,payload:any)=>ctx.app.inject({method:'POST',url:'/api/agy-chat/'+session.id+path,headers,payload}),async cleanup(){await ctx.app.close();rmSync(dir,{recursive:true,force:true});}};
}
