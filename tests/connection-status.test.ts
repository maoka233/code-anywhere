import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConnectionStatus} from '../web/ConnectionStatus.js';
import type {ConnectionStatusProps} from '../web/ConnectionStatus.js';

const render=(props:Partial<ConnectionStatusProps>={})=>renderToStaticMarkup(React.createElement(ConnectionStatus,{state:'connecting',onRetry:()=>{},...props}));

test('a short interruption has a reserved quiet slot and never claims to be online',()=>{
 const html=render();
 assert.match(html,/class="connection-status"/);assert.match(html,/data-state="connecting"/);assert.match(html,/data-visible="false"/);
 assert.match(html,/aria-hidden="true"/);assert.match(html,/disabled=""/);assert.match(html,/tabindex="-1"/);
 assert.doesNotMatch(html,/已连接|role="alert"|connection-banner/);
});
test('persistent connection recovery exposes one explicit accessible read-only retry action',()=>{
 const html=render({delayMs:0});
 assert.match(html,/data-visible="true"/);assert.match(html,/aria-label="实时连接恢复中，重新同步"/);
 assert.match(html,/<button type="button"/);assert.match(html,/tabindex="0"/);assert.doesNotMatch(html,/disabled=""|role="alert"|class="spin"/);
 assert.equal((html.match(/<button/g)||[]).length,1);
});
test('device offline uses a truthful label instead of claiming a successful connection',()=>{
 const html=render({state:'offline',delayMs:0});
 assert.match(html,/data-state="offline"/);assert.match(html,/aria-label="网络已断开，重新同步"/);
 assert.match(html,/恢复网络后可点击重新同步/);assert.doesNotMatch(html,/已连接|连接成功|已恢复/);
});
test('online keeps the same slot with no recovery banner, announcement or focusable control',()=>{
 const html=render({state:'online',delayMs:0});
 assert.match(html,/class="connection-status"/);assert.match(html,/data-state="online"/);assert.match(html,/data-visible="false"/);
 assert.match(html,/disabled=""/);assert.match(html,/tabindex="-1"/);assert.doesNotMatch(html,/已连接|连接成功|连接已恢复|connection-banner/);
});
