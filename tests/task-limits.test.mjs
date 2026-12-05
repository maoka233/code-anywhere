import test from 'node:test';
import assert from 'node:assert/strict';
import taskLimits,{DEFAULT_COMMAND_TIMEOUT_SECONDS} from '../scripts/pi-task-limits-extension.mjs';
function setup(){const hooks={},statuses=[];taskLimits({on:(name,fn)=>hooks[name]=fn});return{hooks,statuses,ctx:{ui:{setStatus:(name,text)=>statuses.push({name,data:JSON.parse(text)})}}};}
test('omitted shell timeout receives a finite default, without wrapping execution',()=>{
 const {hooks,statuses,ctx}=setup();const e={toolName:'bash',toolCallId:'t',input:{command:'printf test'}};
 hooks.tool_call(e,ctx);assert.equal(e.input.timeout,DEFAULT_COMMAND_TIMEOUT_SECONDS);assert.equal(DEFAULT_COMMAND_TIMEOUT_SECONDS,600);assert.equal(e.input.command,'printf test');assert.equal(statuses[0].data.timeoutSeconds,600);assert.ok(!JSON.stringify(statuses).includes('printf'));
});
test('explicit long and fractional deadlines are retained, invalid values stay native validation errors',()=>{
 const {hooks,statuses,ctx}=setup();for(const timeout of [3600,0.5,0,-1,null,'bad',Infinity]){const e={toolName:'bash',toolCallId:'t',input:{command:'true',timeout}};hooks.tool_call(e,ctx);assert.equal(e.input.timeout,timeout);}assert.equal(statuses.length,2);
});
test('timeout covers powershell and command prefixes but never changes non-shell arguments',()=>{
 const {hooks,ctx}=setup();for(const command of ['FOO=bar sleep 2','timeout 5 sleep 2','# comment\nfind . -type d']){const e={toolName:'bash',toolCallId:'b',input:{command}};hooks.tool_call(e,ctx);assert.equal(e.input.timeout,600);}
 const e={toolName:'powershell',toolCallId:'p',input:{command:'Get-Date'}};hooks.tool_call(e,ctx);assert.equal(e.input.timeout,600);
 const other={toolName:'read',toolCallId:'r',input:{path:'/tmp/test'}};hooks.tool_call(other,ctx);assert.deepEqual(other.input,{path:'/tmp/test'});
});
test('model guidance explains long jobs and does not encourage replay',()=>{const {hooks}=setup();const out=hooks.before_agent_start({systemPrompt:'ORIGINAL'});assert.ok(out.systemPrompt.startsWith('ORIGINAL'));assert.match(out.systemPrompt,/explicit finite timeout/);assert.match(out.systemPrompt,/do not blindly repeat/);});
