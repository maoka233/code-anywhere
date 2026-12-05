import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePairingCode } from '../shared/pairing.js';
import { fixture } from './helpers.js';
import { newPairCode } from '../server/auth.js';
const code='abcdefghijkl_-12';
test('pairing input accepts a trimmed code',()=>assert.equal(parsePairingCode('  '+code+'  '),code));
test('pairing input extracts public and localhost links without following them',()=>{
  for(const origin of ['http://127.0.0.1:4317','https://pi.example.com'])assert.equal(parsePairingCode(origin+'/#pair='+code),code);
  assert.equal(parsePairingCode('#pair='+code),code);
});
test('pairing input rejects malformed, missing, or executable links',()=>{
  for(const value of ['', 'abc','https://pi.example.com/','https://pi.example.com/?pair='+code,'javascript:alert(1)','https://pi.example.com/#pair=bad%20code'])assert.throws(()=>parsePairingCode(value));
});
test('pair endpoint accepts full links from an older client and remains one-time',async()=>{
  const f=await fixture();try{
    const pair=newPairCode(f.store,f.config);
    const input={method:'POST' as const,url:'/api/pair',headers:{origin:'http://127.0.0.1:4317'},payload:{code:pair.url,name:'link test'}};
    const first=await f.app.inject(input);assert.equal(first.statusCode,200);assert.ok(first.cookies[0].httpOnly);
    const second=await f.app.inject(input);assert.equal(second.statusCode,401);
  }finally{await f.close();}
});
test('pasted links cannot override origin validation or consume a code from a foreign origin',async()=>{
  const f=await fixture();try{
    const pair=newPairCode(f.store,f.config);
    const bad=await f.app.inject({method:'POST',url:'/api/pair',headers:{origin:'https://other.example'},payload:{code:pair.url}});assert.equal(bad.statusCode,403);
    const good=await f.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4317'},payload:{code:pair.url}});assert.equal(good.statusCode,200);
  }finally{await f.close();}
});
test('malformed pairing link returns a clear 400 instead of a server error',async()=>{
  const f=await fixture();try{
    const result=await f.app.inject({method:'POST',url:'/api/pair',headers:{origin:'http://127.0.0.1:4317'},payload:{code:'http://127.0.0.1:4317/'}});assert.equal(result.statusCode,400);assert.match(result.json().error,/#pair=/);
  }finally{await f.close();}
});
