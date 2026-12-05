import test from 'node:test';import assert from 'node:assert/strict';
import {RepeatedOutput} from '../server/repeated-output.js';import {TaskWatch} from '../server/task-watch.js';import {quietProgress} from '../shared/task-progress.js';import {defaultExecution} from '../server/execution-policy.js';
const paragraph='The current test is reviewing a synthetic client and checking whether the interface needs updating. We should inspect the documentation and compare the available operations before deciding what to change. The client might be correct, but the names of some operations may have changed. We need to check the documentation and review the client before making any changes.\n\n';
test('prolonged repetitive output gets a diagnostic without abort/retry policy changes',()=>{
 const w=new TaskWatch(0);w.observe({type:'message_start',message:{role:'assistant'}},0);
 for(let i=0;i<70;i++)w.observe({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:paragraph}},i*1000);
 assert.equal(w.summary().notice?.kind,'repetitive_output');assert.equal(w.timeoutReason(70001,defaultExecution),undefined);
 assert.match(quietProgress(w.summary(),70001).label,/疑似重复输出/);
 w.observe({type:'tool_execution_start',toolCallId:'t',toolName:'read'},71000);assert.equal(w.summary().notice,undefined);
});
test('short repetition, real long-form variety, and progressing numbered evidence do not warn',()=>{
 const short=new RepeatedOutput(0);for(let i=0;i<10;i++)short.push(paragraph,i*1000);assert.equal(short.since,undefined);
 const evidence=new RepeatedOutput(0);for(let i=0;i<2000;i++)evidence.push(`Step_${i} artifact_${i} checksum_${i} received_${i} verified_${i} file_${i}\n`,i*100);assert.equal(evidence.since,undefined);
});
test('warning clears on distinct new content and completed message',()=>{
 const r=new RepeatedOutput(0);for(let i=0;i<80;i++)r.push(paragraph,i*1000);assert.ok(r.since);
 for(let i=0;i<600;i++)r.push(`unique_${i} new_${i} code_${i} check_${i} result_${i} `,81000+i);assert.equal(r.since,undefined);
 const w=new TaskWatch(0);for(let i=0;i<80;i++)w.observe({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:paragraph}},i*1000);
 w.observe({type:'message_end',message:{role:'assistant'}},81000);assert.equal(w.summary().notice,undefined);
});
test('thinking and repetitive tool output are not treated as repetitive answer text',()=>{
 const w=new TaskWatch(0);for(let i=0;i<80;i++)w.observe({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:paragraph}},i*1000);assert.equal(w.summary().notice,undefined);
 w.observe({type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:{timeout:7200}},81000);
 for(let i=0;i<80;i++)w.observe({type:'tool_execution_update',toolCallId:'t',partialResult:{content:[{type:'text',text:paragraph}]}},82000+i*1000);
 assert.equal(w.summary().notice,undefined);assert.equal(w.timeoutReason(3600000,defaultExecution),undefined);
});
test('upstream response evidence is independent of output progress and survives summary snapshots',()=>{
 const w=new TaskWatch(1000);w.observe({type:'pa_provider_request',state:'sending',provider:'A',model:'same',api:'openai-completions',at:2000},2000);
 assert.equal(w.lastProgressAt,1000);w.observe({type:'pa_provider_request',state:'responded',provider:'A',model:'same',api:'openai-completions',at:2500,status:200},2500);
 assert.equal(w.summary().providerRequest?.status,200);assert.equal(w.lastProgressAt,1000);
 w.observe({type:'pa_provider_request',state:'sending',provider:'B',model:'same',api:'openai-responses',at:4000},4000);assert.equal(w.summary().providerRequest?.status,undefined);
});
