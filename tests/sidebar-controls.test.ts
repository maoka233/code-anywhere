import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
// SSR assertions use the real components. Node does not run Vite's CSS asset
// loader, so adapt only this side-effect stylesheet while loading the modules.
// Reading it still fails for a missing asset; browser tests cover its rendering.
const [{SessionList,sessionActivity},{ComposerAction,composerAction},{ExecutionStatus}]=await (async()=>{
 const styleUrl=new URL('../web/modal-behavior.css',import.meta.url).href;
 const hooks=registerHooks({load(url,context,nextLoad){
  if(url!==styleUrl)return nextLoad(url,context);
  readFileSync(new URL(url));
  return {format:'module',source:'export {};',shortCircuit:true};
 }});
 try{return await Promise.all([import('../web/SessionList.js'),import('../web/ComposerAction.js'),import('../web/ExecutionStatus.js')]);}
 finally{hooks.deregister();}
})();
import type {Session,Run,Workspace} from '../shared/types.js';
const session:Session={id:'one',title:'保留的会话',workspace_id:'ws',pi_path:'',provider:'p',model:'m',thinking:'off',archived:0,created_at:1,updated_at:1};
const workspace:Workspace={id:'ws',name:'日常助手',path:'/fixture',created_at:1};
const run=(state:Run['state']):Run=>({id:'r',session_id:'one',operation_id:'operation',message:'fixture',state,attachments:[],started_at:1,ended_at:null,error:null,created_at:1});
const list=(runs:Run[]=[])=>renderToStaticMarkup(React.createElement(SessionList,{sessions:[session],workspaces:[workspace],runs,active:'one',query:'',archived:false,onSelect:()=>{},onAction:()=>{}}));
const action=(running:boolean,hasContent=false,cancelling=false)=>renderToStaticMarkup(React.createElement(ComposerAction,{runId:'r',running,cancelling,hasContent,canSend:hasContent,sending:false,retry:false,onStop:async()=>{}}));

test('ordinary sessions have no repeated icon or state marker and retain title/workspace/menu',()=>{const html=list();assert.doesNotMatch(html,/lucide-message-square|session-state-dot/);assert.match(html,/保留的会话/);assert.match(html,/日常助手/);assert.match(html,/会话选项：保留的会话/);});
test('current session has a semantic selected state independent of background color',()=>{assert.match(list(),/aria-current="true"/);});
test('all active states have real labels and quiet/working/attention tones',()=>{for(const state of ['queued','starting','running','retrying','waiting_for_user','cancelling'] as const){const status=sessionActivity(state);assert.ok(status?.label);assert.match(list([run(state)]),/session-state-dot/);}assert.equal(sessionActivity('waiting_for_user')?.tone,'attention');assert.equal(sessionActivity('queued')?.tone,'quiet');});
test('finished or failed historical runs never look like a still-running sidebar task',()=>{for(const state of ['completed','failed','cancelled','interrupted'] as const){assert.equal(sessionActivity(state),null);assert.doesNotMatch(list([run(state)]),/session-state-dot/);}});
test('unavailable and empty lists have explicit non-destructive empty states',()=>{const html=renderToStaticMarkup(React.createElement(SessionList,{sessions:[],workspaces:[],runs:[],active:'',query:'foo',archived:false,onSelect:()=>{},onAction:()=>{}}));assert.match(html,/没有找到相关会话/);});
test('a working empty composer has one non-submit stop button in the primary position',()=>{const html=action(true);assert.match(html,/type="button"/);assert.match(html,/aria-label="停止"/);assert.match(html,/data-action="stop"/);assert.doesNotMatch(html,/disabled=""/);});
test('typing a follow-up enables send, and emptying it restores stop',()=>{assert.equal(composerAction(true,false,true),'send');assert.equal(composerAction(true,false,false),'stop');assert.match(action(true,true),/type="submit"/);});
test('cancelling cannot become send just because a new draft is typed',()=>{assert.equal(composerAction(true,true,true),'stop');assert.match(action(true,true,true),/aria-label="正在停止"/);assert.match(action(true,true,true),/disabled=""/);});
test('idle empty composer is disabled send, never a fake stop',()=>{assert.match(action(false),/data-action="send"/);assert.match(action(false),/disabled=""/);});
test('execution status is informational and no longer contains a separate stop button',()=>{const html=renderToStaticMarkup(React.createElement(ExecutionStatus,{run:run('running'),projection:null,running:true,connection:'online',lastSyncedAt:1,archived:false}));assert.doesNotMatch(html,/<button|stop-text/);});
