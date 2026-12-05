import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {fixture} from './helpers.js';
import {newPairCode} from '../server/auth.js';
import {hash} from '../server/store.js';
import {normalizeTheme,resolveTheme,themeOptions} from '../web/appearance.js';
const publicOrigin='https://pi.example.test';

test('public HTTP landing redirects to configured HTTPS with path and query, not request credentials',async()=>{
 const f=await fixture();try{f.config.publicOrigin=publicOrigin;
  for(const method of ['GET','HEAD'] as const){const r=await f.app.inject({method,url:'/index.html?view=mobile',headers:{host:'pi.example.test','x-forwarded-proto':'http'}});assert.equal(r.statusCode,308,r.body);assert.equal(r.headers.location,publicOrigin+'/index.html?view=mobile');assert.equal(r.headers['set-cookie'],undefined);}
 }finally{await f.close();}
});
test('HTTPS has HSTS and no redirect loop; local Mac HTTP still works',async()=>{
 const f=await fixture();try{f.config.publicOrigin=publicOrigin;
  const https=await f.app.inject({url:'/api/health',headers:{host:'pi.example.test','x-forwarded-proto':'https'}});assert.equal(https.statusCode,200);assert.equal(https.headers['strict-transport-security'],'max-age=31536000');assert.equal(https.headers.location,undefined);
  const local=await f.app.inject({url:'/api/health',headers:{host:'127.0.0.1:4317'}});assert.equal(local.statusCode,200);assert.equal(local.headers.location,undefined);assert.equal(local.headers['strict-transport-security'],undefined);
 }finally{await f.close();}
});
test('wrong-scheme pairing keeps the one-time code unused, same code succeeds on HTTPS and cannot be reused',async()=>{
 const f=await fixture();try{f.config.publicOrigin=publicOrigin;const code=newPairCode(f.store,f.config).code;
  const request={method:'POST' as const,url:'/api/pair',payload:{code,name:'Notebook regression'}};
  const wrong=await f.app.inject({...request,headers:{host:'pi.example.test',origin:'http://pi.example.test','x-forwarded-proto':'http'}});
  assert.equal(wrong.statusCode,403);assert.equal(wrong.headers.location,undefined);assert.equal(wrong.json().code,'ORIGIN_MISMATCH');assert.equal(wrong.json().publicOrigin,publicOrigin);assert.match(wrong.json().error,/HTTPS/);assert.ok(f.store.one('SELECT * FROM pairing WHERE code_hash=?',hash(code)));
  const headers={host:'pi.example.test',origin:publicOrigin,'x-forwarded-proto':'https'};
  const paired=await f.app.inject({...request,headers});assert.equal(paired.statusCode,200,paired.body);assert.equal(paired.cookies[0].secure,true);assert.equal(paired.cookies[0].httpOnly,true);assert.equal((await f.app.inject({...request,headers})).statusCode,401);
  const cookie=paired.cookies[0].name+'='+paired.cookies[0].value;assert.equal((await f.app.inject({url:'/api/me',headers:{...headers,cookie}})).statusCode,200);
 }finally{await f.close();}
});
test('foreign origins and null origins remain rejected and cannot consume a pairing code',async()=>{
 const f=await fixture();try{f.config.publicOrigin=publicOrigin;const code=newPairCode(f.store,f.config).code;
  for(const origin of ['https://other.test','null','https://pi.example.test.attacker.test']){const r=await f.app.inject({method:'POST',url:'/api/pair',headers:{host:'pi.example.test',origin,'x-forwarded-proto':'https'},payload:{code}});assert.equal(r.statusCode,403);assert.ok(f.store.one('SELECT * FROM pairing WHERE code_hash=?',hash(code)));}
 }finally{await f.close();}
});
test('arbitrary Host or forwarded-host cannot invent an HTTPS redirect destination',async()=>{
 const f=await fixture();try{f.config.publicOrigin=publicOrigin;const r=await f.app.inject({url:'/api/health',headers:{host:'other.test','x-forwarded-host':'pi.example.test','x-forwarded-proto':'http'}});assert.equal(r.statusCode,200);assert.equal(r.headers.location,undefined);}finally{await f.close();}
});
test('each of two new devices uses an independent code without revoking the previous device',async()=>{
 const f=await fixture();try{f.config.publicOrigin=publicOrigin;const headers={host:'pi.example.test',origin:publicOrigin,'x-forwarded-proto':'https'};const cookies=[];
  for(const name of ['Notebook','Phone']){const p=await f.app.inject({method:'POST',url:'/api/pair',headers,payload:{name,code:newPairCode(f.store,f.config).code}});assert.equal(p.statusCode,200,p.body);cookies.push(p.cookies[0].name+'='+p.cookies[0].value);}
  for(const cookie of cookies)assert.equal((await f.app.inject({url:'/api/me',headers:{...headers,cookie}})).statusCode,200);
 }finally{await f.close();}
});
test('appearance preference uses an allowlist and system choice follows actual dark preference',()=>{
 assert.equal(themeOptions.length,6);assert.equal(normalizeTheme('ocean'),'ocean');assert.equal(normalizeTheme('injected'),'jade');assert.equal(normalizeTheme(null),'jade');assert.equal(resolveTheme('system',true),'graphite');assert.equal(resolveTheme('system',false),'jade');assert.equal(resolveTheme('sand',true),'sand');
});
test('pre-paint theme restoration matches runtime for all preferences and survives storage errors',()=>{
 const source=readFileSync(new URL('../public/appearance-init.js',import.meta.url),'utf8');
 for(const choice of [...themeOptions.map(t=>t.id),'bad'])for(const isDark of [true,false]){
  const element={dataset:{} as any,style:{} as any};let meta='';runInNewContext(source,{localStorage:{getItem:()=>choice},matchMedia:()=>({matches:isDark}),document:{documentElement:element,querySelector:()=>({setAttribute:(_k:string,v:string)=>{meta=v;}})}});
  assert.equal(element.dataset.theme,resolveTheme(normalizeTheme(choice),isDark));assert.match(meta,/^#[0-9a-f]{6}$/);
 }
 const element={dataset:{} as any,style:{}};runInNewContext(source,{localStorage:{getItem(){throw Error('denied')}},matchMedia:()=>({matches:false}),document:{documentElement:element,querySelector:()=>null}});assert.equal(element.dataset.theme,'jade');
});
