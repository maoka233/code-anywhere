import { EventEmitter } from 'node:events';
import type { Store } from './store.js';
import type { WireEvent } from '../shared/types.js';
/** Ordered, bounded UI event journal. Message deltas are batched, not replayed as commands. */
export class Events extends EventEmitter {
  pending: {sessionId:string|null;runId:string|null;type:string;data:any}[]=[];
  timer:ReturnType<typeof setTimeout>|null=null;
  count=0;
  constructor(public store:Store){super();this.setMaxListeners(100);}
  publish(sessionId:string|null,runId:string|null,type:string,data:any,immediate=false){
    this.pending.push({sessionId,runId,type,data});
    if(immediate||this.pending.length>=100)this.flush();
    else if(!this.timer)this.timer=setTimeout(()=>this.flush(),25);
  }
  flush(){
    if(this.timer){clearTimeout(this.timer);this.timer=null;}
    const entries=this.pending.splice(0);if(!entries.length)return;
    const events=this.store.transaction(()=>entries.map(e=>this.store.append(e.sessionId,e.runId,e.type,e.data)));
    for(const event of events)this.emit('event',event as WireEvent);
    this.count+=events.length;if(this.count>=1000){this.store.prune();this.count=0;}
  }
  close(){this.flush();this.removeAllListeners();}
}
