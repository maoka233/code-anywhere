import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageStatus } from '../web/MessageStatus.js';
import type { NativeMessage } from '../shared/types.js';
const render=(extra:Partial<NativeMessage>)=>renderToStaticMarkup(createElement(MessageStatus,{message:{role:'assistant',content:[],...extra}}));
test('native abort is a localized neutral status and preserves raw details',()=>{
 const html=render({stopReason:'aborted',errorMessage:'This operation was aborted'});
 assert.match(html,/本次生成已停止/);assert.match(html,/role="status"/);assert.match(html,/<details>/);assert.match(html,/This operation was aborted/);assert.doesNotMatch(html,/inline-error/);
});
test('abort without an error message still renders stopped state',()=>{
 const html=render({stopReason:'aborted'});assert.match(html,/本次生成已停止/);assert.doesNotMatch(html,/<details>/);
});
test('provider errors remain errors',()=>{const html=render({stopReason:'error',errorMessage:'Upstream 429'});assert.match(html,/inline-error/);assert.match(html,/Upstream 429/);assert.doesNotMatch(html,/本次生成已停止/);});
test('text matching is not used to misclassify failures as cancellation',()=>{assert.match(render({stopReason:'error',errorMessage:'Request aborted by upstream policy'}),/inline-error/);});
test('successful messages have no error or stop notice',()=>{assert.equal(render({stopReason:'stop'}),'');});

const cancelledRun={id:'r',session_id:'s',operation_id:'op',state:'cancelled' as const,message:'test',attachments:[],started_at:100,ended_at:200,error:null,created_at:99};
test('provider error-shaped abort uses the matching cancelled run receipt',()=>{
 const html=renderToStaticMarkup(createElement(MessageStatus,{message:{role:'assistant',content:[],stopReason:'error',timestamp:150,errorMessage:'This operation was aborted'},runs:[cancelledRun]}));
 assert.match(html,/本次生成已停止/);assert.doesNotMatch(html,/inline-error/);assert.match(html,/This operation was aborted/);
});
test('an older abort-looking error is not hidden by a later cancelled run',()=>{
 for(const timestamp of [undefined,50,250]){
  const html=renderToStaticMarkup(createElement(MessageStatus,{message:{role:'assistant',content:[],stopReason:'error',timestamp,errorMessage:'This operation was aborted'},runs:[cancelledRun]}));assert.match(html,/inline-error/);
 }
});
