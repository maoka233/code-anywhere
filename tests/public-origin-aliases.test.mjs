import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig} from '../server/config.ts';
import {publicEntry} from '../server/entry-origin.ts';
import {newPairCode} from '../server/auth.ts';
import {createApp} from '../server/app.ts';
const primary='https://app.example.test',alias='https://old.example.test';
const temporary=()=>mkdtempSync(join(tmpdir(),'pi-origin-alias-'));

test('public aliases are explicit exact HTTPS origins and canonicalized',()=>{
  const dataDir=temporary();try{
    const c=loadConfig({dataDir,publicOrigin:primary,publicOriginAliases:[alias+'/',alias,primary]});
    assert.deepEqual(c.publicOriginAliases,[alias]);
    for(const value of ['http://old.example.test','https://user:pass@old.example.test','https://old.example.test/path','https://old.example.test/?x=1','https://old.example.test/#x',null,{}])assert.throws(()=>loadConfig({dataDir,publicOrigin:primary,publicOriginAliases:[value]}));
    assert.throws(()=>loadConfig({dataDir,publicOrigin:primary,publicOriginAliases:alias}));
    assert.deepEqual(loadConfig({dataDir,publicOrigin:primary}).publicOriginAliases,[]);
  }finally{rmSync(dataDir,{recursive:true,force:true});}
});

test('primary and registered alias upgrade only their own hosts and never replay unsafe requests',()=>{
 const config={publicOrigin:primary,publicOriginAliases:[alias]};
 for(const origin of [primary,alias]){
  const host=new URL(origin).host,req={method:'GET',url:'/route?q=1',headers:{host,'x-forwarded-proto':'http'},socket:{remoteAddress:'127.0.0.1'},protocol:'http'};
  assert.equal(publicEntry(req,config).redirect,origin+'/route?q=1');
  assert.deepEqual(publicEntry({...req,headers:{...req.headers,'x-forwarded-proto':'https'}},config),{matches:true,https:true,redirect:null});
  assert.equal(publicEntry({...req,method:'POST'},config).redirect,null);
  assert.equal(publicEntry({...req,headers:{...req.headers,'x-forwarded-proto':'https'},socket:{remoteAddress:'203.0.113.12'}},config).https,false);
 }
 for(const host of ['evil.example','app.example.test.evil.example','127.0.0.1:4317'])assert.equal(publicEntry({headers:{host},method:'GET',url:'/',socket:{remoteAddress:'127.0.0.1'},protocol:'http'},config).matches,false);
});

test('real app pairs on both registered origins, preserves authentication and rejects unknown origins',async()=>{
 const dataDir=temporary();let ctx;
 try{
  ctx=await createApp({dataDir,publicOrigin:primary,publicOriginAliases:[alias],port:4317});
  const {app,store,config}=ctx;
  for(const origin of [primary,alias]){
   const headers={host:new URL(origin).host,origin,'x-forwarded-proto':'https'};
   const anon=await app.inject({method:'GET',url:'/api/me',headers});assert.equal(anon.statusCode,401);
   const code=newPairCode(store,config);assert.equal(new URL(code.url).origin,primary);
   const evil=await app.inject({method:'POST',url:'/api/pair',headers:{...headers,origin:'https://evil.example'},payload:{code:code.code}});assert.equal(evil.statusCode,403);assert.equal(evil.json().code,'ORIGIN_MISMATCH');
   const insecure=await app.inject({method:'POST',url:'/api/pair',headers:{...headers,origin:origin.replace('https:','http:')},payload:{code:code.code}});assert.equal(insecure.statusCode,403);
   const pair=await app.inject({method:'POST',url:'/api/pair',headers,payload:{code:code.code,name:'Isolated origin migration fixture'}});assert.equal(pair.statusCode,200);
   const cookie=pair.headers['set-cookie'];assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=Strict/i);assert.doesNotMatch(cookie,/Domain=/i);
   const authHeaders={...headers,cookie:cookie.split(';')[0]};const me=await app.inject({method:'GET',url:'/api/me',headers:authHeaders});assert.equal(me.statusCode,200);assert.equal(me.json().publicOrigin,primary);
   const denied=await app.inject({method:'GET',url:'/api/me',headers:{...authHeaders,origin:'https://evil.example'}});assert.equal(denied.statusCode,403);
   const replay=await app.inject({method:'POST',url:'/api/pair',headers,payload:{code:code.code}});assert.equal(replay.statusCode,401);
   const http=await app.inject({method:'GET',url:'/api/health',headers:{host:new URL(origin).host,'x-forwarded-proto':'http'}});assert.equal(http.statusCode,308);assert.equal(http.headers.location,origin+'/api/health');
   const https=await app.inject({method:'GET',url:'/api/health',headers});assert.equal(https.statusCode,200);assert.match(https.headers['strict-transport-security'],/max-age=/);
  }
  const missing=await app.inject({method:'POST',url:'/api/pair',payload:{code:'missing-origin'}});assert.equal(missing.statusCode,403);
 }finally{if(ctx)await ctx.app.close();rmSync(dataDir,{recursive:true,force:true});}
});
