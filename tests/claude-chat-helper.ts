import type {ChatDriver,DriverContext} from '../server/claude-chat-driver.js';
import {emptyClaudeMetadata} from '../shared/claude-chat.js';
export class FakeChatDriver implements ChatDriver {
 alive=true;calls:any[]=[];closed=false;ready=Promise.resolve({...emptyClaudeMetadata(),commands:[{name:'compact',description:'整理历史'},{name:'fixture',description:'测试指令'}],models:[{value:'fixture',displayName:'Fixture model',supportedEffortLevels:['low','high']}]});
 constructor(public ctx:DriverContext){}
 send(message:any,id:string){this.calls.push({message,id});this.ctx.onMessage({type:'system',subtype:'init',session_id:'native-'+this.ctx.session.id,model:this.ctx.session.model||'fixture',permissionMode:this.ctx.session.permission_mode,tools:['Bash','Read'],mcp_servers:[],slash_commands:['compact','fixture']});}
 async setEffort(value:string){this.calls.push({effort:value});}
 async interrupt(){this.calls.push({interrupt:true});this.ctx.onMessage({type:'result',subtype:'error_during_execution',is_error:true,errors:['aborted']});}
 async close(){this.alive=false;this.closed=true;}
 async info(kind:string){return kind==='commands'?(await this.ready).commands:[];}
 async stopTask(id:string){this.calls.push({stopTask:id});}
 emit(m:any){this.ctx.onMessage(m);}
}
