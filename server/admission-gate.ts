/** Short admission barrier: independent sends share startup; history, settings
 * and workspace mutations keep exclusive admission. Runs are tracked separately
 * after startup so an entire model turn never owns this gate. FIFO writers are
 * not bypassed by later readers. This gate is deliberately not reentrant. */
export class AdmissionGate {
 private readers=0;
 private writing=false;
 private waiting:{exclusive:boolean;enter:()=>void}[]=[];
 private drain(){
  if(this.writing)return;
  const first=this.waiting[0];if(!first)return;
  if(first.exclusive){if(this.readers)return;this.waiting.shift();this.writing=true;first.enter();return;}
  while(this.waiting.length&&!this.waiting[0].exclusive){const next=this.waiting.shift()!;this.readers++;next.enter();}
 }
 private async run<T>(exclusive:boolean,fn:()=>Promise<T>):Promise<T>{
  await new Promise<void>(enter=>{this.waiting.push({exclusive,enter});this.drain();});
  try{return await fn();}finally{if(exclusive)this.writing=false;else this.readers--;this.drain();}
 }
 shared<T>(fn:()=>Promise<T>):Promise<T>{return this.run(false,fn);}
 exclusive<T>(fn:()=>Promise<T>):Promise<T>{return this.run(true,fn);}
}
