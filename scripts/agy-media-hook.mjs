#!/usr/bin/env node
/** Scoped app IPC. Image bytes exist here only while being passed to native
 * Hooks; they are never notices/SSE/browser storage. No socket means no-op. */
import {createConnection} from 'node:net';
const kind=process.argv[2],path=process.env.PI_ANYWHERE_AGY_SOCKET,token=process.env.PI_ANYWHERE_AGY_TOKEN;
let finished=false,socket,timer;
function finish(value,code=0){if(finished)return;finished=true;clearTimeout(timer);socket?.destroy();if(code){process.stderr.write('Pi Anywhere native context delivery failed; no automatic replay.\n');process.exit(code);}process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(0));}
function failure(reason){if(kind==='PreInvocation')finish({},1);else finish(kind==='PreToolUse'?{decision:'deny',reason}:{});}
if(!path||!token)finish(kind==='PreToolUse'?{decision:'allow'}:{});
else{
 let input='';timer=setTimeout(()=>failure('原生确认超时，未允许执行'),300000);
 process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>1024*1024)failure('原生确认请求过大');});process.stdin.on('error',()=>failure('无法读取原生确认请求'));
 process.stdin.on('end',()=>{if(finished)return;try{
  const parsed=JSON.parse(input);let response='';socket=createConnection(path,()=>socket.write(JSON.stringify({token,kind,input:parsed})+'\n'));
  socket.setEncoding('utf8');socket.on('error',()=>failure('Pi Anywhere 确认通道不可用'));
  socket.on('data',chunk=>{response+=chunk;if(Buffer.byteLength(response)>16*1024*1024){failure('原生附件上下文超过上限');return;}const i=response.indexOf('\n');if(i<0)return;try{const value=JSON.parse(response.slice(0,i));if(value.fatalError){failure('原生附件上下文未能安全准备');return;}if(kind==='PreToolUse'&&!['allow','deny'].includes(value.decision))finish({});else finish(value);}catch{failure('确认响应无法识别');}});
  socket.on('end',()=>{if(!finished)failure('确认通道提前关闭');});
 }catch{failure('原生确认请求格式无效');}});
}
