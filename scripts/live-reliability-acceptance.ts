/** One explicitly bounded live model smoke in an owned session. Never reruns a user task. */
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {loadConfig} from '../server/config.js';
import {Store} from '../server/store.js';
import {newPairCode} from '../server/auth.js';
const config=loadConfig(),origin=config.publicOrigin||`http://127.0.0.1:${config.port}`;
const store=new Store(config.dataDir),pair=newPairCode(store,config);store.close();
const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:390,height:844}});
let id='',paired=false;
const report:any={at:new Date().toISOString(),origin,scope:'One live original Pi call through configured Sub; no file or tool task; not a performance benchmark and does not prove Sub preserves every reasoning parameter.'};
async function snapshot(){return page.evaluate(async id=>{const r=await fetch('/api/sessions/'+id+'/snapshot');if(!r.ok)throw Error('Snapshot failed');return r.json();},id);}
try{
 await page.goto(origin+'/#pair='+pair.code);await page.getByRole('button',{name:'连接我的 Mac',exact:true}).click();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();paired=true;
 id=await page.evaluate(async()=>{const workspaces=await(await fetch('/api/workspaces')).json();const id=crypto.randomUUID();const r=await fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,workspace_id:workspaces[0].id,title:'低推理连通验收（无工具）'})});if(!r.ok)throw Error('Create own test session failed');localStorage.setItem('pa.active',id);return id;});
 await page.reload();await page.getByRole('textbox',{name:'消息',exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('select[aria-label="推理强度"]')?.getAttribute('disabled')===null,undefined,{timeout:30000});
 await page.getByLabel('推理强度',{exact:true}).selectOption('low');
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('连通性验收：只回复 PI_LOW_CONNECTION_OK。不要调用任何工具，不要读取或修改文件。');
 const started=Date.now();await page.getByRole('button',{name:'发送消息',exact:true}).click();await page.locator('.run-finish').waitFor({timeout:60000});
 const s=await snapshot();report.elapsedMs=Date.now()-started;report.runState=s.run?.state;report.model={provider:s.session.provider,id:s.session.model,thinking:s.session.thinking};report.error=s.run?.error||null;
 const calls=s.projection.messages.flatMap((m:any)=>Array.isArray(m.content)?m.content:[]).filter((b:any)=>b.type==='toolCall');report.toolCalls=calls.length;
 const answer=s.projection.messages.filter((m:any)=>m.role==='assistant').at(-1);report.answer=(Array.isArray(answer?.content)?answer.content:[]).filter((x:any)=>x.type==='text').map((x:any)=>x.text).join('\n');
 assert.equal(s.run.state,'completed');assert.equal(s.session.thinking,'low');assert.equal(calls.length,0);assert.match(report.answer,/PI_LOW_CONNECTION_OK/);report.state='passed';
}catch(e:any){report.state='failed';report.error=e.message;}
finally{
 if(paired){try{
  if(id){let s=await snapshot();if(s.run&&['queued','starting','running','retrying','waiting_for_user','cancelling'].includes(s.run.state)){
   await page.evaluate(async id=>{const r=await fetch('/api/sessions/'+id+'/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation_id:crypto.randomUUID(),type:'stop'})});if(!r.ok)throw Error('Own test stop failed');},id);
   for(let n=0;n<20;n++){await page.waitForTimeout(250);s=await snapshot();if(!['queued','starting','running','retrying','waiting_for_user','cancelling'].includes(s.run.state))break;}
  }
  await page.evaluate(async id=>{const r=await fetch('/api/sessions/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({archived:true})});if(!r.ok)throw Error('Own test archive failed');},id);}
  await page.evaluate(async()=>{const r=await fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!r.ok)throw Error('Own test logout failed');});report.cleanup='own session archived and temporary device revoked';
 }catch(e:any){report.cleanup='unconfirmed: '+e.message;report.state='failed';}}
 const dir=join(config.root,'docs/evidence');mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'live-reliability.json'),JSON.stringify(report,null,2)+'\n');await browser.close();console.log('LIVE_SMOKE',JSON.stringify(report));
}
if(report.state!=='passed')throw Error('Live smoke did not pass; see bounded report, no automatic rerun');
