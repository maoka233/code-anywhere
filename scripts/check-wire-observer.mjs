import {createServer} from 'node:http';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {observeWireUsage,numericUsage,summarizeResponse} from './observe-wire-usage.mjs';
assert.deepEqual(numericUsage({input_tokens:5000,secret:'PRIVATE',input_tokens_details:{cached_tokens:4096,private:'PRIVATE'}}),{input_tokens:5000,input_tokens_details:{cached_tokens:4096}});
const event={type:'response.completed',response:{id:'do-not-log',reasoning:{effort:'high'},output:[{text:'PRIVATE_TEXT'}],usage:{input_tokens:5000,input_tokens_details:{cached_tokens:4096},output_tokens:20,output_tokens_details:{reasoning_tokens:10},total_tokens:5020}}};
const bytes=gzipSync(Buffer.from('event: response.completed\ndata: '+JSON.stringify(event)+'\n\n'));
assert.equal(summarizeResponse(bytes,'gzip').usage.input_tokens_details.cached_tokens,4096);
const server=createServer(async(req,res)=>{for await(const _ of req){}res.writeHead(200,{'Content-Type':'text/event-stream','Content-Encoding':'gzip','x-request-id':'fixture-request-0001','set-cookie':'PRIVATE_COOKIE'});res.write(bytes.subarray(0,9));res.end(bytes.subarray(9));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`,records=[];
const stop=observeWireUsage({origin,onRecord:r=>records.push(r)});
try{
 const r=await fetch(origin+'/v1/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer PRIVATE_KEY'},body:JSON.stringify({model:'fixture',input:'PRIVATE_PROMPT',reasoning:{effort:'high'},prompt_cache_key:'PRIVATE_SESSION',stream:true})});await r.text();
 await new Promise(r=>setTimeout(r,20));
 assert.equal(records.length,2,JSON.stringify(records));assert.equal(records[0].effort,'high');assert.equal(records[1].responseEffort,'high');assert.equal(records[1].usage.input_tokens_details.cached_tokens,4096);assert.equal(records[1].requestId,'fixture-request-0001');assert.ok(!JSON.stringify(records).includes('PRIVATE'));
 await(await fetch(origin+'/unrelated',{method:'POST',body:'other'})).text();assert.equal(records.length,2);
 console.log('PASS raw wire observer: real chunk events, gzip, 4096 usage, high effort, request ID, no credentials/text in output, unrelated endpoint ignored');
}finally{stop();server.closeAllConnections();await new Promise(r=>server.close(r));}
