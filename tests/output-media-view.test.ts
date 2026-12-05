import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,writeFileSync,symlinkSync} from 'node:fs';
import {fixture} from './helpers.js';
import {messageUrl,imageDownloadUrl} from '../shared/output-media.js';
import {outputImageMime} from '../server/output-media.js';
import {conversationRows} from '../shared/conversation-view.js';
import {safeMessage} from '../shared/projection.js';

const context={sessionId:'owned-session',workspacePath:'/Users/example/project'};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEeoAAAAASUVORK5CYII=','base64');
const call=(id:string)=>({role:'assistant',timestamp:1,content:[{type:'thinking',thinking:'private fixture'},{type:'toolCall',id,name:'read',arguments:{path:'note.md'}}]});
const result=(id:string)=>({role:'toolResult',timestamp:2,toolCallId:id,toolName:'read',content:[{type:'text',text:'fixture output'}]});

test('relative output media resolves to its session file API, not the website root',()=>{
 const url=messageUrl('outputs/sample%20image.png',context,'image');
 assert.equal(url,'/api/sessions/owned-session/file?path=outputs%2Fsample%20image.png&preview=1');
 assert.equal(messageUrl('file:///Users/example/project/sample.png',context,'image'),'/api/sessions/owned-session/file?path=%2FUsers%2Fexample%2Fproject%2Fsample.png&preview=1');
 assert.equal(messageUrl('/Users/example/project/sample.png',context,'image'),'/api/sessions/owned-session/file?path=%2FUsers%2Fexample%2Fproject%2Fsample.png&preview=1');
});
test('remote image query and local download semantics are preserved',()=>{
 const remote='https://images.example.test/render.png?token=fixture-only';assert.equal(messageUrl(remote,context,'image'),remote);
 assert.equal(imageDownloadUrl(messageUrl('a.png',context,'image')),'/api/sessions/owned-session/file?path=a.png&download=1');
 assert.equal(messageUrl('#heading',context),'#heading');assert.equal(messageUrl('mailto:hello@example.test',context),'mailto:hello@example.test');
});
test('unsupported protocols are rejected, sandbox paths are never guessed or silently relocated',()=>{
 for(const url of ['javascript:alert(1)','data:text/html,hello','//other.example/file.png','file://foreign-host/a.png','bad%ZZ'])assert.equal(messageUrl(url,context,'image'),'');
 assert.equal(messageUrl('sandbox:/mnt/data/not-on-this-mac.png',context,'image'),'/api/sessions/owned-session/file?path=%2Fmnt%2Fdata%2Fnot-on-this-mac.png&preview=1');
});
test('media sniffing checks content instead of trusting filename extensions',()=>{
 assert.equal(outputImageMime(png),'image/png');assert.equal(outputImageMime(Buffer.from('<html>not a PNG</html>')),undefined);
 assert.equal(outputImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),'image/svg+xml');
});
test('workspace raster previews stream inline, downloads retain attachment disposition and auth',async()=>{
 const f=await fixture();try{const s=await f.session();writeFileSync(join(f.ws.path,'sample image.png'),png);const base=`/api/sessions/${s.id}/file?path=sample%20image.png`;
 const preview=await f.app.inject({url:base+'&preview=1',headers:f.headers});assert.equal(preview.statusCode,200,preview.body);assert.match(String(preview.headers['content-type']),/^image\/png/);assert.match(String(preview.headers['content-disposition']),/^inline/);assert.equal(preview.headers['cache-control'],'no-store');assert.deepEqual(preview.rawPayload,png);
 const download=await f.app.inject({url:base,headers:f.headers});assert.equal(download.statusCode,200);assert.match(String(download.headers['content-disposition']),/^attachment/);
 assert.equal((await f.app.inject({url:base+'&preview=1'})).statusCode,401);
 }finally{await f.close();}
});
test('preview errors are explicit and cannot cross the workspace or execute disguised HTML',async()=>{
 const f=await fixture();try{const s=await f.session();writeFileSync(join(f.ws.path,'fake.png'),'<html>not a PNG</html>');writeFileSync(join(f.dir,'outside.png'),png);symlinkSync(join(f.dir,'outside.png'),join(f.ws.path,'escape.png'));
 for(const [path,status] of [['missing.png',404],['fake.png',415],['escape.png',403],['../outside.png',403]] as const){const r=await f.app.inject({url:`/api/sessions/${s.id}/file?path=${encodeURIComponent(path)}&preview=1`,headers:f.headers});assert.equal(r.statusCode,status,r.body);}
 }finally{await f.close();}
});
test('inline SVG is isolated by a non-executable sandbox CSP; normal downloads still work',async()=>{
 const f=await fixture();try{const s=await f.session();writeFileSync(join(f.ws.path,'vector.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><script>window.fixture=true</script></svg>');
 const r=await f.app.inject({url:`/api/sessions/${s.id}/file?path=vector.svg&preview=1`,headers:f.headers});assert.equal(r.statusCode,200);assert.match(String(r.headers['content-security-policy']),/^sandbox;/);assert.match(String(r.headers['content-security-policy']),/default-src 'none'/);
 }finally{await f.close();}
});
test('native output image is retrievable by entry ID and live timestamp without leaking bytes into snapshots',async()=>{
 const f=await fixture();try{const s=await f.session(),m={role:'toolResult',toolCallId:'image-tool',toolName:'read',timestamp:172000001,content:[{type:'text',text:'sample'},{type:'image',mimeType:'image/png',data:png.toString('base64')}]};
 writeFileSync(s.pi_path,JSON.stringify({type:'message',id:'image-entry',parentId:null,message:m})+'\n');const original=readFileSync(s.pi_path);
 for(const query of ['entryId=image-entry&index=1','timestamp=172000001&role=toolResult&toolCallId=image-tool&index=1']){const r=await f.app.inject({url:`/api/sessions/${s.id}/image?${query}`,headers:f.headers});assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.rawPayload,png);assert.match(String(r.headers['content-type']),/image\/png/);}
 assert.equal(safeMessage(m).content[1].data,undefined);assert.equal(f.manager.snapshot(s.id).projection.messages[0].content[1].data,undefined);assert.deepEqual(readFileSync(s.pi_path),original);
 const bad=await f.app.inject({url:`/api/sessions/${s.id}/image?entryId=image-entry&index=0`,headers:f.headers});assert.equal(bad.statusCode,404);
 }finally{await f.close();}
});
test('native image access cannot select an inactive branch, another session, or an ambiguous timestamp',async()=>{
 const f=await fixture();try{const s=await f.session(),other=await f.session(),m={role:'assistant',timestamp:99,content:[{type:'image',mimeType:'image/png',data:png.toString('base64')}]};
 writeFileSync(s.pi_path,[{type:'message',id:'root',parentId:null,message:m},{type:'message',id:'old-branch',parentId:'root',message:m},{type:'message',id:'active-branch',parentId:'root',message:m}].map(e=>JSON.stringify(e)).join('\n')+'\n');
 for(const url of [`/api/sessions/${s.id}/image?entryId=old-branch&index=0`,`/api/sessions/${other.id}/image?entryId=active-branch&index=0`,`/api/sessions/${s.id}/image?timestamp=99&role=assistant&index=0`])assert.equal((await f.app.inject({url,headers:f.headers})).statusCode,404);
 assert.equal((await f.app.inject({url:`/api/sessions/${s.id}/image?entryId=active-branch&index=-1`,headers:f.headers})).statusCode,400);
 }finally{await f.close();}
});
test('twenty sequential calls and results become one display group, without changing native messages',()=>{
 const messages=Array.from({length:20},(_,i)=>[call('t'+i),result('t'+i)]).flat();const original=JSON.stringify(messages),rows=conversationRows(messages);
 assert.equal(rows.length,1);assert.equal(rows[0].kind,'activity');assert.ok(rows[0].kind==='activity'&&rows[0].items.length===40);assert.equal(JSON.stringify(messages),original);
});
test('user messages, explicit final answers and failures stay outside folded execution details',()=>{
 const final={role:'assistant',content:[{type:'text',phase:'final_answer',text:'Visible final answer'},{type:'toolCall',id:'t2',name:'read',arguments:{}}]};
 const failure={role:'assistant',content:[],stopReason:'error',errorMessage:'Visible failure'};
 const rows=conversationRows([call('t1'),result('t1'),{role:'user',content:'A new request'},call('t2'),result('t2'),final,failure]);
 assert.deepEqual(rows.map(r=>r.kind),['activity','message','activity','message','message']);
});
test('a live execution group keeps its key as results arrive; an image-only assistant reply remains a message',()=>{
 const first=call('t'),before=conversationRows([first]),after=conversationRows([first,result('t')]);assert.equal(before[0].key,after[0].key);
 const image={role:'assistant',content:[{type:'image',mimeType:'image/png'}]};assert.equal(conversationRows([image])[0].kind,'message');assert.equal(conversationRows([first,result('t'),image]).at(-1)?.kind,'message');
});
