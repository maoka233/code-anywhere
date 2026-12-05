import {randomUUID} from 'node:crypto';
import type {AgyDriver,AgyDriverContext} from '../server/agy-driver.js';
export class FakeAgyDriver implements AgyDriver {
 alive=true;closed=false;sent:string[]=[];interrupts=0;confirmStop=true;nativeId:string;step=0;initialized=false;staleExecutable=false;
 ready=Promise.resolve({version:'fixture-1.5.16',efforts:['low','medium','high','xhigh','max']});
 executableChanged=()=>this.staleExecutable;
 verifyImageTransport:()=>Promise<void>=async()=>{};
 constructor(readonly ctx:AgyDriverContext){this.nativeId=ctx.session.native_id||randomUUID();}
 send(message:string){this.sent.push(message);if(!this.initialized){this.initialized=true;this.emit({event:'init',conversation_id:this.nativeId,init:{tools:['view_file','run_command'],cwd:this.ctx.cwd}});}}
 emit(event:any){this.ctx.onEvent(event);}
 text(text='Fixture answer'){this.emit({event:'step_update',step_update:{conversation_id:this.nativeId,step_index:this.step++,step_type:'agent_response',state:'DONE',text_delta:text}});}
 result(status='SUCCESS',usage={input_tokens:10,output_tokens:3}){this.emit({event:'result',result:{conversation_id:this.nativeId,status,response:'Fixture answer',usage}});}
 async interrupt(){this.interrupts++;if(this.confirmStop)this.alive=false;return {confirmed:this.confirmStop};}
 async close(){this.closed=true;this.alive=false;}
}
