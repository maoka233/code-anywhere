/** Read Pi's public runtime model metadata only. No prompt, credential or header values are emitted. */
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {loadConfig} from '../server/config.js';import {PiRpc} from '../server/rpc.js';
const config=loadConfig(),temp=mkdtempSync(join(tmpdir(),'pa-model-flags-'));
const rpc=new PiRpc(config,temp,join(temp,'probe.jsonl'),config.defaultProvider,config.defaultModel,'low');
try{
 const state=await rpc.request('get_state');const list=await rpc.request('get_available_models');
 const allowed=['supportsReasoningEffort','thinkingFormat','sendSessionAffinityHeaders','sessionAffinityFormat','supportsLongCacheRetention','supportsStore','supportsDeveloperRole'];
 const models=(list.models||[]).map((m:any)=>({provider:m.provider,id:m.id,api:m.api,reasoning:m.reasoning,thinkingLevelMap:m.thinkingLevelMap,compat:Object.fromEntries(allowed.filter(k=>m.compat?.[k]!==undefined).map(k=>[k,m.compat[k]]))}));
 const result={at:new Date().toISOString(),current:{provider:state.model?.provider,id:state.model?.id,thinking:state.thinkingLevel},models,scope:'Only explicitly allowlisted model capability metadata from native Pi RPC; no provider keys, URLs, headers, conversation content or database access'};
 writeFileSync(join(config.root,'docs/evidence/effective-model-flags.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
}finally{await rpc.close();rmSync(temp,{recursive:true,force:true});}
