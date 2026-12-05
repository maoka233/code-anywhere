import test from 'node:test';
import assert from 'node:assert/strict';
import {messageContent,textPhase} from '../shared/message-content.js';
import {applyEvent,emptyProjection,safeMessage,textOf} from '../shared/projection.js';

const signature=(phase:string)=>JSON.stringify({v:1,id:'msg_fixture',phase});
const message=(content:any)=>({role:'assistant',content});
const update=(p:ReturnType<typeof emptyProjection>,event:any)=>applyEvent(p,{type:'message_update',assistantMessageEvent:event});

test('separates native signed commentary, reasoning and final answer without flattening them',()=>{
  const m=message([{type:'thinking',thinking:'REASONING_FIXTURE'},{type:'text',text:'PROGRESS_FIXTURE',textSignature:signature('commentary')},{type:'text',text:'ANSWER_FIXTURE',textSignature:signature('final_answer')}]);
  assert.equal(textOf(m.content),'PROGRESS_FIXTURE\nANSWER_FIXTURE'); // old view reproduced
  assert.deepEqual(messageContent(m),{text:'ANSWER_FIXTURE',thinking:'REASONING_FIXTURE',commentary:'PROGRESS_FIXTURE'});
});
test('does not filter legitimate English prose, quotations or code by words',()=>{
  const text='I should explain how this example works.\nI need to use a dictionary.\n```txt\n<think>literal code</think>\n```';
  assert.equal(messageContent(message([{type:'text',text}])).text,text);
});
test('legacy plain string and text signatures remain ordinary answers',()=>{
  assert.equal(messageContent(message('legacy answer')).text,'legacy answer');
  for(const textSignature of ['msg_old','not json','{','null',JSON.stringify({v:2,id:'msg',phase:'commentary'}),JSON.stringify({v:1,phase:'commentary'}),JSON.stringify({v:1,id:'msg',phase:'unknown'})]){
    const b={type:'text',text:'answer',textSignature};assert.equal(textPhase(b),undefined);assert.equal(messageContent(message([b])).text,'answer');
  }
});
test('never classifies user or tool output as assistant commentary',()=>{
  const content=[{type:'text',text:'tool or user literal',textSignature:signature('commentary')}];
  for(const role of ['user','toolResult'])assert.deepEqual(messageContent({role,content}),{text:'tool or user literal',thinking:'',commentary:''});
});
test('explicit phase metadata is accepted only for known text phases',()=>{
  assert.equal(textPhase({type:'text',phase:'commentary'}),'commentary');
  assert.equal(textPhase({type:'thinking',phase:'final_answer'}),undefined);
  assert.equal(textPhase({type:'text',phase:'unknown'}),undefined);
});
test('opaque reasoning signatures never become visible answer content',()=>{
  const m=message([{type:'thinking',thinking:'',thinkingSignature:JSON.stringify({encrypted_content:'opaque-cipher-fixture'})},{type:'toolCall',id:'t',name:'read',arguments:{path:'a'}}]);
  assert.deepEqual(messageContent(m),{text:'',thinking:'',commentary:''});
});
test('malformed or sparse display blocks cannot crash the message view',()=>{
  const content=[null,undefined,,{type:'text',text:42},{type:'thinking',thinking:{}},{type:'text',text:'valid'}];
  assert.equal(messageContent(message(content)).text,'valid');assert.equal(textOf(content),'valid');
});
test('safeMessage clones content and arguments rather than mutating native source',()=>{
  const source=message([{type:'text',text:'source'},{type:'toolCall',id:'t',arguments:{path:'source'}}]);
  const safe=safeMessage(source);safe.content[0].text='changed';safe.content[1].arguments.path='changed';
  assert.equal(source.content[0].text,'source');assert.equal(source.content[1].arguments.path,'source');
});
test('typed native deltas keep thinking out of answer at every streaming step',()=>{
  const p=emptyProjection();applyEvent(p,{type:'message_start',message:message([])});
  update(p,{type:'thinking_start',contentIndex:0});
  for(const delta of ['REASON','ING']){update(p,{type:'thinking_delta',contentIndex:0,delta});assert.equal(messageContent(p.current!).text,'');}
  update(p,{type:'thinking_end',contentIndex:0,content:'REASONING'});
  update(p,{type:'text_start',contentIndex:1});update(p,{type:'text_delta',contentIndex:1,delta:'ANSWER'});
  assert.deepEqual(messageContent(p.current!),{text:'ANSWER',thinking:'REASONING',commentary:''});
});
test('phase metadata survives start, delta and end projections',()=>{
  const p=emptyProjection();applyEvent(p,{type:'message_start',message:message([])});
  update(p,{type:'text_start',contentIndex:0,textSignature:signature('commentary')});
  update(p,{type:'text_delta',contentIndex:0,delta:'PROGRESS'});update(p,{type:'text_end',contentIndex:0,content:'PROGRESS'});
  assert.equal(messageContent(p.current!).text,'');assert.equal(messageContent(p.current!).commentary,'PROGRESS');
});
test('authoritative partial replaces state and is not appended a second time',()=>{
  const p=emptyProjection();applyEvent(p,{type:'message_start',message:message([])});
  const partial=message([{type:'thinking',thinking:'REASONING'},{type:'text',text:'你好',textSignature:signature('final_answer')}]);
  update(p,{type:'text_delta',contentIndex:1,delta:'好',partial});
  assert.equal(messageContent(p.current!).text,'你好');assert.equal(partial.content[1].text,'你好');
  update(p,{type:'text_delta',contentIndex:1,delta:'！'});assert.equal(partial.content[1].text,'你好');
});
test('authoritative partial can recover a missing message_start without phase loss',()=>{
  const p=emptyProjection();const partial=message([{type:'text',text:'PROGRESS',textSignature:signature('commentary')}]);
  update(p,{type:'text_end',contentIndex:0,content:'PROGRESS',partial});
  assert.equal(messageContent(p.current!).commentary,'PROGRESS');assert.equal(messageContent(p.current!).text,'');
});
test('mismatched delta types do not leave hybrid text/thinking blocks',()=>{
  const p=emptyProjection();applyEvent(p,{type:'message_start',message:message([{type:'text',text:'stale'}])});
  update(p,{type:'thinking_delta',contentIndex:0,delta:'REASONING'});
  assert.deepEqual(p.current!.content[0],{type:'thinking',thinking:'REASONING'});
  update(p,{type:'text_delta',contentIndex:0,delta:'ANSWER'});
  assert.deepEqual(p.current!.content[0],{type:'text',text:'ANSWER'});
});
test('missing, negative and noninteger block indices never overwrite index zero',()=>{
  const p=emptyProjection();applyEvent(p,{type:'message_start',message:message([{type:'text',text:'keep'}])});
  for(const contentIndex of [undefined,null,-1,1.2,'0',10000])update(p,{type:'thinking_delta',contentIndex,delta:'BAD'});
  assert.deepEqual(p.current!.content,[{type:'text',text:'keep'}]);
});
test('interleaved tool and thinking events retain stable content indices',()=>{
  const p=emptyProjection();applyEvent(p,{type:'message_start',message:message([])});
  update(p,{type:'thinking_start',contentIndex:0});update(p,{type:'toolcall_start',contentIndex:1,id:'t',toolName:'read'});
  update(p,{type:'text_start',contentIndex:2});update(p,{type:'thinking_delta',contentIndex:0,delta:'THINK'});
  update(p,{type:'text_delta',contentIndex:2,delta:'ANSWER'});update(p,{type:'toolcall_end',contentIndex:1,toolCall:{type:'toolCall',id:'t',name:'read',arguments:{path:'note'}}});
  assert.equal(p.current!.content[1].arguments.path,'note');assert.equal(messageContent(p.current!).text,'ANSWER');
});
test('message_end/history preserve the same classification without rewriting raw message',()=>{
  const p=emptyProjection(),m=message([{type:'text',text:'PROGRESS',textSignature:signature('commentary')},{type:'text',text:'ANSWER',textSignature:signature('final_answer')}]);
  const before=JSON.stringify(m);applyEvent(p,{type:'message_end',message:m});
  const fromHistory=safeMessage(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(messageContent(p.messages[0]),messageContent(fromHistory));assert.equal(JSON.stringify(m),before);assert.equal(p.current,null);
});
test('terminal done/error message snapshots restore typed content without deltas',()=>{
  for(const type of ['done','error']){const p=emptyProjection();const m=message([{type:'thinking',thinking:'THINK'},{type:'text',text:'ANSWER'}]);update(p,{type,...(type==='done'?{message:m}:{error:m})});assert.equal(messageContent(p.current!).text,'ANSWER');}
});
