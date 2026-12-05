/** Explicit, process-local diagnostics for synthetic requests only. No request text or credentials are emitted. */
import {channel} from 'node:diagnostics_channel';
import {createHash} from 'node:crypto';
import {gunzipSync,inflateSync,brotliDecompressSync} from 'node:zlib';
import {appendFileSync} from 'node:fs';
const efforts=new Set(['none','off','minimal','low','medium','high','xhigh','max','auto']);
const effort=v=>typeof v==='string'&&efforts.has(v)?v:null;
const digest=v=>createHash('sha256').update(String(v)).digest('hex');
const token=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0?n:undefined;
export function numericUsage(value){
 const out={};if(!value||typeof value!=='object')return out;
 for(const k of ['input_tokens','output_tokens','total_tokens','prompt_tokens','completion_tokens','cached_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens']){const n=token(value[k]);if(n!==undefined)out[k]=n;}
 for(const k of ['input_tokens_details','output_tokens_details','prompt_tokens_details','completion_tokens_details']){
  const d={};for(const field of ['cached_tokens','reasoning_tokens','text_tokens','audio_tokens','image_tokens']){const n=token(value[k]?.[field]);if(n!==undefined)d[field]=n;}
  if(Object.keys(d).length)out[k]=d;
 }
 return out;
}
export function summarizeResponse(raw,encoding=''){
 let data=raw;
 if(encoding==='gzip'&&raw[0]===0x1f&&raw[1]===0x8b)data=gunzipSync(raw,{maxOutputLength:2*1024*1024});
 else if(encoding==='br')data=brotliDecompressSync(raw,{maxOutputLength:2*1024*1024});
 else if(encoding==='deflate')data=inflateSync(raw,{maxOutputLength:2*1024*1024});
 const text=data.toString('utf8');let found;
 for(const line of text.split('\n')){
  if(!line.startsWith('data:'))continue;let e;try{e=JSON.parse(line.slice(5).trim());}catch{continue;}
  if(['response.completed','response.incomplete','response.failed'].includes(e.type))found={event:e.type,response:e.response||{}};
  else if(e.usage)found={event:'chat.usage',response:e};
 }
 if(!found){try{const response=JSON.parse(text);found={event:'json',response};}catch{return {terminalCaptured:false};}}
 const r=found.response;return {terminalCaptured:true,event:found.event,responseEffort:effort(r.reasoning?.effort||r.reasoning_effort),usage:numericUsage(r.usage)};
}
function header(raw,name){
 if(Array.isArray(raw)){for(let i=0;i+1<raw.length;i+=2)if(String(raw[i]).toLowerCase()===name)return String(raw[i+1]);}
 else if(raw&&typeof raw==='object'){for(const [k,v]of Object.entries(raw))if(k.toLowerCase()===name)return String(v);}
 return '';
}
export function observeWireUsage({origin,onRecord,maxRequests=4,maxBytes=2*1024*1024}){
 const target=new URL(origin).origin,records=new WeakMap(),subscriptions=[];let count=0;
 const emit=x=>{try{onRecord(x);}catch{}};
 const subscribe=(name,fn)=>{const c=channel('undici:request:'+name),safe=v=>{try{fn(v);}catch{emit({stage:'observer_error',channel:name});}};c.subscribe(safe);subscriptions.push([c,safe]);};
 subscribe('create',({request})=>{
  if(String(request.origin)!==target||request.method!=='POST'||!['/v1/responses','/v1/chat/completions'].includes(request.path)||count>=maxRequests)return;
  records.set(request,{index:++count,path:request.path,started:Date.now(),sent:[],received:[],sentBytes:0,receivedBytes:0,status:0,encoding:''});
 });
 subscribe('bodyChunkSent',({request,chunk})=>{const r=records.get(request);if(!r)return;const b=Buffer.from(chunk);r.sentBytes+=b.length;if(r.sentBytes<=maxBytes)r.sent.push(b);else r.sent=[];});
 subscribe('bodySent',({request})=>{
  const r=records.get(request);if(!r)return;
  const body=Buffer.concat(r.sent);r.sent=[];
  if(r.sentBytes>maxBytes||!body.length){emit({stage:'sent',index:r.index,payloadCaptured:false});return;}
  const b=JSON.parse(body.toString());
  emit({stage:'sent',index:r.index,at:new Date(r.started).toISOString(),path:r.path,payloadCaptured:true,payloadHash:digest(body),cacheKeyHash:b.prompt_cache_key?digest(b.prompt_cache_key):null,effort:effort(b.reasoning?.effort||b.reasoning_effort),stream:b.stream===true,bytes:r.sentBytes});
 });
 subscribe('headers',({request,response})=>{const r=records.get(request);if(!r)return;r.status=response.statusCode;r.encoding=header(response.headers,'content-encoding');const id=header(response.headers,'x-request-id');r.requestId=/^[a-zA-Z0-9_-]{8,100}$/.test(id)?id:undefined;});
 subscribe('bodyChunkReceived',({request,chunk})=>{const r=records.get(request);if(!r)return;const b=Buffer.from(chunk);r.receivedBytes+=b.length;if(r.receivedBytes<=maxBytes)r.received.push(b);else r.received=[];});
 subscribe('trailers',({request})=>{
  const r=records.get(request);if(!r)return;records.delete(request);
  const details=r.receivedBytes<=maxBytes?summarizeResponse(Buffer.concat(r.received),r.encoding):{terminalCaptured:false,limitExceeded:true};r.received=[];
  emit({stage:'received',index:r.index,status:r.status,elapsedMs:Date.now()-r.started,requestId:r.requestId,bytes:r.receivedBytes,...details});
 });
 subscribe('error',({request,error})=>{const r=records.get(request);if(!r)return;records.delete(request);emit({stage:'transport_error',index:r.index,elapsedMs:Date.now()-r.started,code:/^[A-Z_0-9]{1,80}$/.test(error?.code||'')?error.code:'UNCLASSIFIED'});});
 return ()=>subscriptions.forEach(([c,fn])=>c.unsubscribe(fn));
}
if(process.env.PI_DIAGNOSTIC_ORIGIN&&process.env.PI_DIAGNOSTIC_LOG){
 const stop=observeWireUsage({origin:process.env.PI_DIAGNOSTIC_ORIGIN,onRecord:record=>appendFileSync(process.env.PI_DIAGNOSTIC_LOG,JSON.stringify(record)+'\n',{mode:0o600})});
 process.once('exit',stop);
}
