/** Seamless Antigravity continuity helpers.
 *
 * The client sees ONE logical conversation regardless of which account or
 * model executes a turn. Internally a cross-account route still uses a verified
 * native fork (account HOMEs are isolated), but that fork is an implementation
 * detail recorded in lineage, never a user-visible branch.
 */

/** Official account quota exhaustion. Capacity/503 errors are NOT quota: they
 * are transient upstream conditions and must not mark an account exhausted. */
export function agyQuotaExhausted(value:unknown):boolean {
  const s=typeof value==='string'?value:value instanceof Error?value.message:value&&typeof value==='object'?String((value as any).message||(value as any).error?.message||(value as any).error||''):'';
  if(/no capacity available|UNAVAILABLE \(code 503\)|model[_ ]?capacity[_ ]?exhausted/i.test(s))return false;
  return /individual quota reached|quota (?:has been )?(?:reached|exceeded|exhausted)|exceeded (?:your|the) (?:current )?quota|resource[_ ]?exhausted|insufficient.*quota|rate.?limit.*quota|no quota|upgrade your subscription to increase your limits|额度.*(?:耗尽|用尽)/i.test(s);
}

/** "Resets in 4h56m34s" -> absolute timestamp. Only an official native reset
 * hint is used; it is a routing hint, not proof that quota has recovered. */
export function agyQuotaResetAt(value:unknown,now=Date.now()):number|undefined {
  const m=String(value||'').match(/resets?\s+in\s+((?:\d+\s*[dhms]\s*)+)/i);if(!m)return undefined;
  const unit:Record<string,number>={d:86400000,h:3600000,m:60000,s:1000};let ms=0;
  for(const part of m[1].matchAll(/(\d+)\s*([dhms])/gi))ms+=Number(part[1])*unit[part[2].toLowerCase()];
  return Number.isFinite(ms)&&ms>0&&ms<=366*86400000?now+ms:undefined;
}

/** Sent only when quota runs out AFTER native tools already executed in the
 * current turn. It is recorded as a hidden native input (never a page message,
 * never a rewind point) so the next account resumes instead of restarting. */
export const AGY_SEAMLESS_CONTINUE='[系统自动续接] 上一个账号在执行本轮任务时额度用尽，已切换到新的可用账号，完整上下文（包括已经执行的工具结果）均已保留。请直接从中断处继续完成上一条用户请求：先核对已经完成的步骤，不要重复已经完成的文件修改、命令或外部操作。';

export interface NativeInputRef {key:string;text:string;}
export interface PageInputRef {id:string;text:string;nativeId?:string;
  /** Legacy message whose delivery was never evidenced (no native ID stamp,
   * no observed output in its run). It may be excluded ONLY when the remaining
   * sequence then matches the native sequence exactly. */
  unconfirmed?:boolean;}

const fits=(r:NativeInputRef,p:PageInputRef,_prefix:string)=>r.text===p.text&&(!p.nativeId||p.nativeId===r.key);

/** Unique order-preserving embedding of native inputs into page messages where
 * only `unconfirmed` page messages may be skipped. Returns undefined when there
 * is no embedding or more than one (ambiguity is never resolved by guessing). */
function embed(rs:NativeInputRef[],ps:PageInputRef[],prefix:string):number[]|undefined {
  const n=rs.length,m=ps.length;if(n>m||(n+1)*(m+1)>4_000_000)return undefined;
  // ways[i][j]: number (capped at 2) of embeddings of rs[i..] into ps[j..].
  const ways=Array.from({length:n+1},()=>new Uint8Array(m+1));
  ways[n][m]=1;for(let j=m-1;j>=0;j--)ways[n][j]=ps[j].unconfirmed?ways[n][j+1]:0;
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--){
    let w=fits(rs[i],ps[j],prefix)?ways[i+1][j+1]:0;if(ps[j].unconfirmed)w+=ways[i][j+1];ways[i][j]=Math.min(2,w);
  }
  if(ways[0][0]!==1)return undefined;
  const out:number[]=[];let i=0,j=0;
  while(i<n){if(fits(rs[i],ps[j],prefix)&&ways[i+1][j+1]===1){out.push(j);i++;j++;}else j++;}
  return out;
}

/** Map native user-input steps to page messages without guessing.
 *  1. Explicit native IDs (stamped from the native stream) are verified anchors.
 *  2. Each gap between anchors must have exactly ONE order-preserving text
 *     embedding; only legacy unconfirmed messages (never evidenced as
 *     delivered) may be skipped. Exact equal sequences are the zero-skip case.
 * Similar-text, partial-subsequence and arbitrary index guessing are forbidden.
 * Returns, for each native input, the mapped page message id (or undefined). */
export function alignAgyInputs(nativeId:string,raw:NativeInputRef[],page:PageInputRef[]):(string|undefined)[] {
  const prefix=nativeId+':',out:(string|undefined)[]=raw.map(()=>undefined),byKey=new Map(raw.map((r,i)=>[r.key,i]));
  if(raw.length===page.length&&new Set(raw.map(r=>r.key)).size===raw.length&&new Set(page.map(p=>p.id)).size===page.length&&raw.every((r,i)=>fits(r,page[i],prefix)))return page.map(p=>p.id);
  const anchors:Array<[number,number]>=[],used=new Set<number>();let conflict=false;
  page.forEach((p,j)=>{const i=p.nativeId?byKey.get(p.nativeId):undefined;if(i===undefined)return;if(used.has(i)||raw[i].text!==p.text){conflict=true;return;}used.add(i);anchors.push([i,j]);});
  if(conflict)return out;
  for(let k=1;k<anchors.length;k++)if(anchors[k][0]<=anchors[k-1][0])return out;
  for(const [i,j] of anchors)out[i]=page[j].id;
  const bounds:Array<[number,number]>=[[-1,-1],...anchors,[raw.length,page.length]];
  for(let k=0;k+1<bounds.length;k++){
    const [i0,j0]=bounds[k],[i1,j1]=bounds[k+1],rs=raw.slice(i0+1,i1),ps=page.slice(j0+1,j1);
    const map=embed(rs,ps,prefix);if(!map)continue;
    map.forEach((j,x)=>{out[i0+1+x]=ps[j].id;});
  }
  return out;
}

/** Usage is accumulated per native attempt, never replaced when credentials change. */
export function addAgyUsage(a:Record<string,number>={},b:Record<string,number>={}):Record<string,number>{
 const out={...a};for(const [key,value]of Object.entries(b))if(Number.isFinite(value)&&value>=0)out[key]=(out[key]||0)+value;return out;
}
