/** Bounded diagnostic, never a cancellation or a claim that a task failed.
 * Compare recent text shingles, not English phrases or assumed thinking prose.
 * Numbers/code identifiers are retained so progressing logs are not normalized
 * into duplicates. Only prose text deltas enter; no tools, keys or output logs. */
export class RepeatedOutput {
 private text='';private pending=0;private received=0;private similar=0;
 since:number|undefined;
 constructor(private startedAt:number){}
 reset(at:number){this.text='';this.pending=0;this.received=0;this.similar=0;this.since=undefined;this.startedAt=at;}
 push(delta:string,at:number){
  this.received+=delta.length;this.pending+=delta.length;this.text=(this.text+delta).slice(-16000);
  if(this.pending<900||this.received<4000||at-this.startedAt<30000)return;
  this.pending=0;
  const words=this.text.toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}_]+/gu)||[];
  if(words.length<540)return;
  const shingles=(from:number,to:number)=>{const s=new Set<string>();for(let i=from;i<to-3;i++)s.add(words.slice(i,i+4).join(' '));return s;};
  const n=words.length,a=shingles(n-180,n),b=shingles(n-360,n-180),c=shingles(n-540,n-360);
  const overlap=(x:Set<string>,y:Set<string>)=>{let same=0;for(const v of x)if(y.has(v))same++;return same/Math.max(1,Math.min(x.size,y.size));};
  if(a.size>=12&&overlap(a,b)>=.86&&overlap(a,c)>=.86){if(++this.similar>=2)this.since??=at;}
  else{this.similar=0;this.since=undefined;}
 }
}
