import {test} from 'node:test';import assert from 'node:assert/strict';
import {claudeConversationRows} from '../shared/claude-conversation-view.js';
import {toolSummary,safeToolLabel,toolArguments} from '../shared/tool-summary.js';
import type {ChatMessage} from '../shared/claude-chat.js';
const m=(id:string,types:string[],parent?:string):ChatMessage=>({id,runId:'r1',role:'assistant',at:1,parent,blocks:types.map(type=>type==='tool'?{type:'tool',name:'Read',id:'t'+id,input:{file_path:'/project/src/main.ts'}}:{type:type as 'text'|'thinking',text:id})});
test('mixed thinking/tools and subagent chatter stay in one closed-by-default activity row',()=>{
 const list:ChatMessage[]=[{...m('user',['text']),role:'user'},m('a',['thinking','tool','tool']),m('b',['thinking']),m('c',['text']),m('d',['tool'],'parent-tool'),m('e',['thinking','text'],'parent-tool'),m('f',['thinking','tool']),m('answer',['text'])];const original=JSON.stringify(list);const r=claudeConversationRows(list);assert.equal(r.filter(x=>x.kind==='activity').length,1);assert.deepEqual(r.filter(x=>x.kind==='message').map(x=>x.message.id),['user','answer']);assert.equal(r.find(x=>x.kind==='activity')?.messages.length,6);assert.equal(JSON.stringify(list),original);
});
test('progress message key remains stable as new calls arrive and existing row is updated',()=>{const a=m('a',['thinking','tool']);const one=claudeConversationRows([a,m('note',['text'])]);const two=claudeConversationRows([a,m('note',['text']),m('b',['tool'])]);assert.equal(one[0].key,two[0].key);});
test('user turns, independent runs and failures never disappear inside tool details',()=>{
 const r=claudeConversationRows([m('t',['tool']),{...m('u',['text']),role:'user'},m('x',['tool']),{...m('error',['text']),blocks:[{type:'text',text:'API Error: budget'}]}, {...m('new',['tool']),runId:'r2'}]);assert.equal(r.filter(x=>x.kind==='activity').length,3);assert.deepEqual(r.filter(x=>x.kind==='message').map(x=>x.message.id),['u','error']);
});
test('labels use native Read paths, Bash descriptions, tasks and streamed arguments',()=>{
 assert.equal(toolSummary('Read',{file_path:'/workspace/frontend/main.ts'}),'读取 frontend/main.ts');assert.equal(toolSummary('Bash',{command:'git status --short',description:'检查工作区改动'}),'执行命令 · 检查工作区改动');assert.equal(toolSummary('TaskGet',{taskId:'3'}),'查看任务 #3');assert.equal(toolSummary('Agent',{description:'分析构建入口'}),'子任务 · 分析构建入口');assert.equal(toolSummary('Read',{},'{"file_path":"/a/b.ts"}'),'读取 a/b.ts');assert.deepEqual(toolArguments({},'{invalid'),{});
});
test('collapsed preview bounds long labels and masks common credentials', () => {
  const sampleToken = ['fixture', 'token', 'value'].join('-');
  const command = 'curl -H "' + 'Authorization: Bearer ' + sampleToken + '" token=abc123 https://example.test';
  assert.ok(safeToolLabel('x'.repeat(1000)).length <= 150);
  assert.ok(!toolSummary('Bash', {command}).includes(sampleToken));
  assert.ok(!safeToolLabel('api_key=123abc').includes('123abc'));
});
