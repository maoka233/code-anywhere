import type {Store} from './store.js';
import type {AgySession} from '../shared/agy.js';
/** The account owning native history is not the user's desired routing account.
 * Keep this invariant when manual selection or automatic model routing changes. */
export class AgyNativeOwners {
 constructor(private store:Store){store.db.exec('CREATE TABLE IF NOT EXISTS agy_native_owners(native_id TEXT PRIMARY KEY,account_id TEXT,source TEXT NOT NULL)');}
 lookup(nativeId:string){return this.store.one<{account_id:string|null}>('SELECT account_id FROM agy_native_owners WHERE native_id=?',nativeId);}
 record(nativeId:string,accountId:string|null,source='verified-native-init'):void {
  const old=this.store.one<{account_id:string|null}>('SELECT account_id FROM agy_native_owners WHERE native_id=?',nativeId);
  if(old&&old.account_id!==accountId)throw Error('原生历史归属冲突；未覆盖原账号记录');
  if(!old)this.store.exec('INSERT INTO agy_native_owners VALUES(?,?,?)',nativeId,accountId,source);
 }
 owner(session:AgySession):string|null {
  const native=session.native_id;if(!native)return session.account_id||null;
  const known=this.store.one<{account_id:string|null}>('SELECT account_id FROM agy_native_owners WHERE native_id=?',native);if(known)return known.account_id;
  // Legacy recovery uses the FIRST saved native binding, not the last route.
  // It is still verified through the native read/fork API before any transfer.
  for(const row of this.store.all<{data:string}>("SELECT data FROM events WHERE session_id=? AND type='agy_chat' ORDER BY seq",session.id)){
   let patches:any[]=[];try{patches=JSON.parse(row.data).patches||[];}catch{}
   const first=patches.find(p=>p.type==='session'&&p.session?.native_id===native);
   if(first){const account=first.session.account_id||null;this.record(native,account,'legacy-first-binding');return account;}
  }
  const versions=this.store.all<{account_id:string|null}>('SELECT DISTINCT account_id FROM agy_chat_versions WHERE session_id=? AND native_id=?',session.id,native);
  if(versions.length===1){this.record(native,versions[0].account_id,'saved-native-branch');return versions[0].account_id;}
  // Unpooled history predates isolated account routing and belongs to the OS HOME.
  if(!session.account_id){this.record(native,null,'unpooled-native-history');return null;}
  throw Error('原生历史缺少可核对的账号归属；没有把旧会话交给另一账号或发送新消息');
 }
}
