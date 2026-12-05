import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {InlineSelect} from '../web/InlineSelect.js';

test('inline dropdown keeps a real labelled native select and the exact route value',()=>{
 const html=renderToStaticMarkup(React.createElement(InlineSelect,{label:'模型',display:'vendor/model',value:'vendor/model',title:'模型：vendor/model',onChange:()=>{}},React.createElement('option',{value:'vendor/model'},'完整模型名称')));
 assert.match(html,/<select[^>]*aria-label="模型"/);assert.match(html,/<option value="vendor\/model" selected=""/);assert.doesNotMatch(html,/<dialog/);
});
test('disabled native selector cannot pretend to allow a switch during execution',()=>{
 const html=renderToStaticMarkup(React.createElement(InlineSelect,{label:'上游',display:'sub',value:'sub',disabled:true,onChange:()=>{}},React.createElement('option',{value:'sub'},'sub')));
 assert.match(html,/data-disabled="true"/);assert.match(html,/<select[^>]*disabled=""/);
});
test('provider and model display names are escaped instead of interpreted as markup',()=>{
 const html=renderToStaticMarkup(React.createElement(InlineSelect,{label:'上游',display:'<script>bad</script>',value:'sub',onChange:()=>{}},React.createElement('option',{value:'sub'},'sub')));
 assert.doesNotMatch(html,/<script>/);assert.match(html,/&lt;script&gt;/);
});
test('app icon references are versioned and PNG assets have the requested dimensions',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../public/manifest.webmanifest',import.meta.url),'utf8'));
 for(const size of [180,192,512]){const bytes=readFileSync(new URL(`../public/icon-${size}.png`,import.meta.url));assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);}
 assert.ok(manifest.icons.every((i:any)=>i.src.endsWith('?v=5')));
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');assert.match(html,/icon-180\.png\?v=5/);
});
