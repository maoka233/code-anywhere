import {createHash} from 'node:crypto';
import {existsSync,readdirSync,readFileSync,realpathSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';

/** Scoped in-memory metadata repairs for Pi RPC. No dependency files are changed
 * on disk. Pinned 0.86.1 verifies exact chunk hashes; upgraded Pi bundles adapt
 * automatically when either upstream already preserves textSignature natively or
 * the exact unique transformation anchors pass behavioral verification. */
export const phaseBridgeRules=Object.freeze([
  {
    file:'chunk-WIUZI2CJ.js',
    sha256:'a85d542043c502be8f1c204929762774b5373fae0f3a21b918bf2df151a1edb8',
    old:'if(item.type==="message"){applyMessagePhaseStopReason(item);let block={type:"text",text:""};',
    replacement:'if(item.type==="message"){applyMessagePhaseStopReason(item);let block={type:"text",text:"",textSignature:encodeTextSignatureV1(item.id,item.phase??void 0)};',
  },
  {
    file:'chunk-CMRUVXTE.js',
    sha256:'2d5dc2025bf5cb9632f83491472677a281f8bfa375840bf785d38a9d7f103e1b',
    old:'function toJsonAssistantMessageEvent(event){if(event.type==="toolcall_start")',
    replacement:'function toJsonAssistantMessageEvent(event){if(event.type==="text_start"||event.type==="text_delta"||event.type==="text_end"){const block=event.partial?.content?.[event.contentIndex];if(block?.type==="text"&&typeof block.textSignature==="string")event={...event,textSignature:block.textSignature};}if(event.type==="toolcall_start")',
  },
]);
const digest=source=>createHash('sha256').update(source).digest('hex');

export function transformPhaseSource(source,file){
  const rule=phaseBridgeRules.find(r=>r.file===file);
  if(!rule)throw new Error('Unknown Pi UI phase bridge target: '+file);
  if(digest(source)!==rule.sha256)throw new Error('Pi UI phase bridge source mismatch for '+file+'. Verify the pinned dependency before updating; no fallback or disk patch was applied.');
  if(source.split(rule.old).length!==2)throw new Error('Pi UI phase bridge anchor is missing or ambiguous: '+file);
  return source.replace(rule.old,rule.replacement);
}

function verifySerializerBehavior(source){
  const start=source.indexOf('function toJsonAssistantMessageEvent(event){');
  const end=source.indexOf('function toJsonEvent(event){',start);
  if(start<0||end<=start)return false;
  let fn;
  try{fn=new Function('return ('+source.slice(start,end)+')')();}catch{return false;}
  const sig=JSON.stringify({v:1,id:'msg_bridge_probe',phase:'commentary'});
  for(const type of ['text_start','text_delta','text_end']){
    const out=fn({type,contentIndex:0,delta:'d',content:'c',partial:{role:'assistant',content:[{type:'text',text:'m',textSignature:sig}]}});
    if(!out||out.textSignature!==sig||out.partial!==undefined)return false;
  }
  const thinking=fn({type:'thinking_delta',contentIndex:0,delta:'s',partial:{content:[{type:'thinking',thinking:'s',thinkingSignature:'opaque-probe'}]}});
  if(JSON.stringify(thinking).includes('opaque-probe'))return false;
  const tool=fn({type:'toolcall_start',contentIndex:0,partial:{content:[{type:'toolCall',id:'c1',name:'read',arguments:{path:'x'}}]}});
  return tool?.type==='toolcall_start';
}

function verifyUpgradedBundle(bundle,cliPath){
  const chunksDir=join(bundle,'chunks');
  const candidates=[cliPath,...(existsSync(chunksDir)?readdirSync(chunksDir).filter(f=>f.endsWith('.js')).sort().map(f=>join(chunksDir,f)):[])]
    .filter(existsSync).map(p=>{const full=realpathSync(p);return {path:full,file:basename(full),url:pathToFileURL(full).href,source:readFileSync(full,'utf8')};});
  const edits=new Map();
  const responsesRule=phaseBridgeRules[0],rpcRule=phaseBridgeRules[1];
  const nativeResponses=candidates.some(c=>c.source.includes(responsesRule.replacement)||/if\(item\.type==="message"\)\{[^}]*encodeTextSignatureV1\(item\.id,item\.phase/.test(c.source));
  if(!nativeResponses){
    const matches=candidates.filter(c=>c.source.includes(responsesRule.old));
    if(matches.length!==1||matches[0].source.split(responsesRule.old).length!==2)
      throw new Error('Pi UI phase bridge Responses anchor changed in upgraded Pi bundle; refusing unverified patch.');
    edits.set(matches[0].url,{...matches[0],transformed:matches[0].source.replace(responsesRule.old,responsesRule.replacement)});
  }
  const rpcHolders=candidates.filter(c=>c.source.includes('function toJsonAssistantMessageEvent(event){'));
  if(rpcHolders.length!==1)throw new Error('Pi UI phase bridge RPC serializer anchor is missing or ambiguous in upgraded Pi bundle.');
  const currentRpc=edits.get(rpcHolders[0].url)?.transformed??rpcHolders[0].source;
  if(!verifySerializerBehavior(currentRpc)){
    if(currentRpc.split(rpcRule.old).length!==2)
      throw new Error('Pi UI phase bridge RPC serializer changed incompatibly in upgraded Pi bundle.');
    const patched=currentRpc.replace(rpcRule.old,rpcRule.replacement);
    if(!verifySerializerBehavior(patched))
      throw new Error('Pi UI phase bridge RPC serializer failed behavioral self-check.');
    edits.set(rpcHolders[0].url,{...rpcHolders[0],transformed:patched});
  }
  return [...edits.values()].map(({url,file,source,transformed})=>({url,file,source,transformed}));
}

export function verifyPiUiPhaseBridge(cli){
  const cliPath=realpathSync(cli),bundle=dirname(cliPath);
  const pkg=JSON.parse(readFileSync(resolve(bundle,'../../package.json'),'utf8'));
  if(pkg.name!=='@earendil-works/pi-coding-agent'||typeof pkg.version!=='string'||!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version))
    throw new Error('Pi UI phase bridge requires a valid @earendil-works/pi-coding-agent package.');
  if(pkg.version==='0.86.1'&&phaseBridgeRules.every(r=>existsSync(join(bundle,'chunks',r.file)))){
    const modules=phaseBridgeRules.map(rule=>{
      const path=realpathSync(join(bundle,'chunks',rule.file));
      const source=readFileSync(path,'utf8');
      return {url:pathToFileURL(path).href,file:rule.file,source,transformed:transformPhaseSource(source,rule.file)};
    });
    return {version:pkg.version,modules};
  }
  return {version:pkg.version,modules:verifyUpgradedBundle(bundle,cliPath)};
}

export function installPiUiPhaseBridge(cli){
  const verified=verifyPiUiPhaseBridge(cli);
  const modules=new Map(verified.modules.map(m=>[m.url,m]));
  return registerHooks({load(url,context,nextLoad){
    const result=nextLoad(url,context),target=modules.get(url);
    if(!target)return result;
    // Validate the bytes actually loaded as well as the preflight file, so a
    // concurrent dependency replacement cannot be silently transformed.
    const loaded=typeof result.source==='string'?result.source:result.source!=null?Buffer.from(result.source).toString('utf8'):null;
    if(loaded!==target.source)throw new Error('Pi UI phase bridge dependency changed during load: '+target.file);
    modules.delete(url); // Release the verified source buffers once this module is loaded.
    return {...result,source:target.transformed};
  }});
}
