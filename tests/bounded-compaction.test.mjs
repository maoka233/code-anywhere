import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {compactBounded,SummaryCache,projectEvidence,estimate,splitText,validateMemory,COMPACTION_VERSION} from '../scripts/compaction-core.mjs';
import register from '../scripts/pi-compaction-extension.mjs';
const memory={goal:'Run authorized task once; preserve receipts',constraints:['Do not rerun deployment'],completed:['Preflight confirmed only'],findings:['Use /usr/bin/python3; missing.md does not exist'],pending:['Apply not yet done'],uncertain:[]};
const response=(stopReason='stop')=>({stopReason,content:[{type:'text',text:JSON.stringify(memory)}],usage:{input:10,output:20,cacheRead:0,cacheWrite:0,totalTokens:30}});
const prep=messages=>({messagesToSummarize:messages,turnPrefixMessages:[],tokensBefore:90000,firstKeptEntryId:'original-kept-id',fileOps:{read:new Set(['a.py']),written:new Set(),edited:new Set()}});
const model={id:'same-model',provider:'fixture',reasoning:true,maxTokens:16384,contextWindow:100000};
async function fixture(fn){const dir=await mkdtemp(join(tmpdir(),'pa-compact-test-'));try{await fn(new SummaryCache(dir),dir);}finally{await rm(dir,{recursive:true,force:true});}}
const conversation=()=>[{role:'user',content:'Please perform the task'},...Array.from({length:30},(_,i)=>({role:'toolResult',toolCallId:'c'+i,toolName:'bash',content:[{type:'text',text:('Unique '+i+' data '+('a'.repeat(200))+'\n').repeat(20)}],isError:false}))];
test('every request is bounded; same generic low-effort path applies to luna and other providers',async()=>fixture(async cache=>{
 for(const provider of ['luna','sub','custom']){let n=0;const before=conversation();const frozen=JSON.stringify(before);const result=await compactBounded({preparation:prep(before),model:{...model,provider},scope:'session',cache,complete:async(m,c,o)=>{n++;assert.equal(m.provider,provider);assert.equal(o.reasoning,'low');assert.ok(estimate(c)<=24000);assert.ok(!c.tools);assert.ok(!JSON.stringify(c).includes('"thinking"'));return response();}});assert.ok(n>1);assert.equal(result.firstKeptEntryId,'original-kept-id');assert.equal(result.details.provider,provider);assert.equal(result.usage.input,n*10);assert.equal(JSON.stringify(before),frozen);}
}));
test('failed later chunk keeps successful prefix; resumed job does not redo prefix',async()=>fixture(async cache=>{
 const args={preparation:prep(conversation()),model,scope:'isolation',cache};let calls=0;
 await assert.rejects(compactBounded({...args,complete:async()=>{if(++calls>1)throw Error('deterministic fixture failure');return response();}}),/deterministic fixture/);
 let progress=[];const result=await compactBounded({...args,progress:x=>progress.push(x),complete:async()=>response()});assert.ok(result.details.cacheHits>=1);assert.ok(progress.some(x=>x.phase==='cached'));
}));
test('length stop, tool call and invalid summary never become a checkpoint',async()=>fixture(async cache=>{
 for(const mode of ['length','tool','invalid']){let n=0;await assert.rejects(compactBounded({preparation:prep([{role:'user',content:'fixture'}]),model,scope:mode,cache,complete:async()=>{n++;return mode==='tool'?{stopReason:'stop',content:[{type:'toolCall',name:'write'}]}:mode==='invalid'?{stopReason:'stop',content:[{type:'text',text:'not-json'}]}:response('length');}}));assert.ok(n<=2);}assert.equal((await readdir(cache.dir)).length,0);
}));
test('exact duplicate result bodies are referenced; changed results and user requests remain',()=>{
 const ms=[{role:'user',content:'x'},{role:'assistant',content:[{type:'toolCall',id:'a',name:'read',arguments:{path:'a.py',offset:1,limit:500}}]},{role:'toolResult',toolCallId:'a',toolName:'read',isError:false,content:[{type:'text',text:'line one\nline two\nlast line'}]},{role:'assistant',content:[{type:'toolCall',id:'b',name:'read',arguments:{path:'a.py',offset:1,limit:2}}]},{role:'toolResult',toolCallId:'b',toolName:'read',isError:false,content:[{type:'text',text:'line one\nline two\n\n[1 more lines in file. Use offset=3 to continue.]'}]},{role:'assistant',content:[{type:'toolCall',id:'c',name:'read',arguments:{path:'missing.md'}}]},{role:'toolResult',toolCallId:'c',toolName:'read',isError:true,content:[{type:'text',text:'ENOENT: no such file'}]}];
 const p=projectEvidence(ms);assert.equal(p.receipts.readCoverage.find(x=>x.path==='a.py').fullReadObserved,true);assert.equal(p.receipts.readCoverage.find(x=>x.path==='missing.md').missing,1);assert.ok(p.records.join('').includes('last line'));
 const repeated=projectEvidence([{role:'toolResult',toolName:'read',content:'same'},{role:'toolResult',toolName:'read',content:'same'},{role:'toolResult',toolName:'read',content:'changed'},{role:'user',content:'refresh'},{role:'toolResult',toolName:'read',content:'same'}]);assert.equal(repeated.receipts.identicalResultBodies,1);
});
test('no source tail truncation and unicode split is byte-lossless',()=>{
 const source=('😀汉字\n'+ 'z'.repeat(200)).repeat(1000)+'LAST_REQUIRED_RECEIPT';const chunks=splitText(source,2000);assert.equal(chunks.join(''),source);assert.ok(chunks.every(c=>estimate(c)<=2000));const p=projectEvidence([{role:'toolResult',toolName:'bash',content:source}]);assert.ok(p.records.join('').includes('LAST_REQUIRED_RECEIPT'));
});
test('cache isolates provider/session/branch and stores only complete summaries privately',async()=>fixture(async(cache,dir)=>{
 let calls=0;const run=(scope,provider,content)=>compactBounded({preparation:prep([{role:'user',content}]),scope,model:{...model,provider},cache,complete:async()=>{calls++;return response();}});
 await run('s1','sub','PRIVATE_TRANSCRIPT_NOT_TO_CACHE');await run('s1','sub','PRIVATE_TRANSCRIPT_NOT_TO_CACHE');assert.equal(calls,1);await run('s2','sub','PRIVATE_TRANSCRIPT_NOT_TO_CACHE');await run('s1','luna','PRIVATE_TRANSCRIPT_NOT_TO_CACHE');await run('s1','sub','CHANGED');assert.equal(calls,4);
 for(const f of await readdir(dir)){const p=join(dir,f);assert.equal((await stat(p)).mode&0o777,0o600);const t=await readFile(p,'utf8');assert.ok(!t.includes('PRIVATE_TRANSCRIPT_NOT_TO_CACHE'));assert.equal(JSON.parse(t).version,COMPACTION_VERSION);}
}));
test('abort and exhausted budget do not submit a checkpoint',async()=>fixture(async cache=>{
 const abort=new AbortController();abort.abort();let calls=0;await assert.rejects(compactBounded({preparation:prep(conversation()),model,scope:'abort',cache,signal:abort.signal,complete:async()=>{calls++;return response();}}),/取消/);assert.equal(calls,0);
 await assert.rejects(compactBounded({preparation:prep(conversation()),model,scope:'cap',cache,maxCalls:1,complete:async()=>response()}),/预算/);
}));
test('extension failure explicitly cancels instead of falling back to one-shot native summary',async()=>{
 let handler;register({on:(name,fn)=>{assert.equal(name,'session_before_compact');handler=fn;}});let notices=[];const result=await handler({signal:new AbortController().signal,reason:'manual',preparation:prep([])},{mode:'tui',model:undefined,ui:{setStatus(){},notify:x=>notices.push(x)}});assert.deepEqual(result,{cancel:true});assert.equal(notices.length,1);
});
test('secret material cannot be persisted in a validated summary',()=>{const s=validateMemory(JSON.stringify({...memory,findings:['sk-' + 'this-is-a-long-private-secret-key','Bearer thisisalongprivatetoken1234']}));assert.ok(!s.includes('sk-this'));assert.ok(!s.includes('thisisalong'));});
