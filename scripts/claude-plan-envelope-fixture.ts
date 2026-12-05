// Native CLI diagnostic using only a NEW temp project and synthetic history.
// No owner session, upstream credential or real provider is read or used.
import {query} from '@anthropic-ai/claude-agent-sdk';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,realpathSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';
const dir=mkdtempSync(join(tmpdir(),'luna-plan-envelope-')),config=join(dir,'config');mkdirSync(config);const file=join(dir,'fixture.txt');writeFileSync(file,'SYNTHETIC_READ_ONLY');
const evidence=join(process.cwd(),'docs/evidence/tools-envelope-20260930');mkdirSync(evidence,{recursive:true});
let calls=0,within=0;const meta:any[]=[];const server=createServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(Buffer.from(c));let b:any={};try{b=JSON.parse(Buffer.concat(chunks).toString())}catch{}
 if(req.url?.includes('count_tokens')){res.setHeader('Content-Type','application/json');res.end('{"input_tokens":100}');return;}
 if(!req.url?.includes('/messages')){res.setHeader('Content-Type','application/json');res.end('{}');return;}
 calls++;within++;const ms=b.messages||[];writeFileSync(join(evidence,'synthetic-native-request.json'),JSON.stringify(b));meta.push({call:calls,roles:ms.map((m:any)=>m.role),systemChars:JSON.stringify(b.system||'').length,instructionMessages:ms.filter((m:any)=>['system','developer'].includes(m.role)).map((m:any)=>({role:m.role,bytes:JSON.stringify(m).length,hash:createHash('sha256').update(JSON.stringify(m)).digest('hex')}))});
 const content=within<3?[{type:'tool_use',id:'fixture-'+calls,name:'Read',input:{file_path:file}}]:[{type:'text',text:'DONE_FIXTURE'}];
 const reason=within<3?'tool_use':'end_turn',id='msg_fixture_'+calls,usage={input_tokens:100,output_tokens:32};
 if(!b.stream){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({type:'message',id,role:'assistant',model:b.model,content,stop_reason:reason,usage}));return;}
 res.setHeader('Content-Type','text/event-stream');const send=(type:string,o:any)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...o})+'\n\n');
 send('message_start',{message:{type:'message',id,role:'assistant',model:b.model,content:[],stop_reason:null,usage}});
 content.forEach((c:any,i)=>{send('content_block_start',{index:i,content_block:c.type==='text'?{type:'text',text:''}:{...c,input:{}}});send('content_block_delta',{index:i,delta:c.type==='text'?{type:'text_delta',text:c.text}:{type:'input_json_delta',partial_json:JSON.stringify(c.input)}});send('content_block_stop',{index:i});});send('message_delta',{delta:{stop_reason:reason,stop_sequence:null},usage:{output_tokens:32}});send('message_stop',{});res.end();
});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as any).port;
const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),75000);
try{
 let nativeId:string|undefined;for(let round=0;round<6;round++){within=0;const q=query({prompt:'SYNTHETIC_ROUND_'+round+': Read fixture.txt and report only its text. This is a bounded local test.',options:{...(nativeId?{resume:nativeId}:{}),cwd:dir,pathToClaudeCodeExecutable:realpathSync(join(homedir(),'.local/bin/claude')),systemPrompt:{type:'preset',preset:'claude_code'},settingSources:[],tools:['Read'],permissionMode:round%2===0?'plan':'default',model:'gpt-6-luna',effort:'low',maxTurns:20,abortController:abort,env:{...process.env,CLAUDE_CONFIG_DIR:config,ANTHROPIC_BASE_URL:`http://127.0.0.1:${port}`,ANTHROPIC_API_KEY:'fixture-only-key',ANTHROPIC_AUTH_TOKEN:'',CLAUDE_CODE_OAUTH_TOKEN:'',DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'},canUseTool:async(tool,input)=>tool==='Read'&&input.file_path===file?{behavior:'allow',updatedInput:input}:{behavior:'deny',message:'Fixture permits this one Read only'}}});
 for await(const m of q){if(m.type==='result'){nativeId=m.session_id;console.log('NATIVE_RESULT',round,m.subtype)}}}
 console.log('NATIVE_PLAN_SHAPE',JSON.stringify({scope:'synthetic-only',calls,first:meta[0],last:meta.at(-1)}));
 writeFileSync(join(evidence,'native-envelope-metadata.json'),JSON.stringify(meta));
}finally{clearTimeout(timer);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
