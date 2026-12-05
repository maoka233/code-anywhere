#!/usr/bin/env node
import {createConnection} from 'node:net';
const kind=process.argv[2],path=process.env.PI_ANYWHERE_AGY_SOCKET,token=process.env.PI_ANYWHERE_AGY_TOKEN;
let finished=false,socket,timer;
function finish(value){if(finished)return;finished=true;clearTimeout(timer);socket?.destroy();process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(0));}
const deny=reason=>kind==='PreToolUse'?{decision:'deny',reason}:{};
// Hooks belonging to another app or an ordinary terminal never use this IPC.
if(!path||!token){finish(kind==='PreToolUse'?{decision:'allow'}:{});}else{
 let input='';timer=setTimeout(()=>finish(deny('手机确认超时，未允许执行')),300000);
 process.stdin.setEncoding('utf8');
 process.stdin.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>1024*1024)finish(deny('原生确认请求过大'));});
 process.stdin.on('error',()=>finish(deny('无法读取原生确认请求')));
 process.stdin.on('end',()=>{if(finished)return;try{
  const parsed=JSON.parse(input);let response='';
  socket=createConnection(path,()=>socket.write(JSON.stringify({token,kind,input:parsed})+'\n'));
  socket.setEncoding('utf8');socket.on('error',()=>finish(deny('Pi Anywhere 确认通道不可用，未允许执行')));
  socket.on('data',chunk=>{response+=chunk;if(response.length>65536){finish(deny('确认响应异常'));return;}const i=response.indexOf('\n');if(i>=0){try{const value=JSON.parse(response.slice(0,i));if(kind==='PreToolUse'&&!['allow','deny'].includes(value.decision))finish({});else finish(value);}catch{finish(deny('确认响应无法识别'));}}});
  socket.on('end',()=>{if(!finished)finish(deny('确认通道提前关闭，未允许执行'));});
 }catch{finish(deny('原生确认请求格式无效'));}});
}
