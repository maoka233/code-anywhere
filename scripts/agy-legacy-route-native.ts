import assert from 'node:assert/strict';
import {join} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {readFileSync,writeFileSync,realpathSync,mkdirSync,lstatSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {loadConfig} from '../server/config.js';
import {Store} from '../server/store.js';
import {agyExecutable} from '../server/agy-driver.js';
import {AgyNativeOwners} from '../server/agy-native-owners.js';
import {AgySharedHistory} from '../server/agy-shared-history.js';
import {NativeAgyHistoryClient,openIsolatedAgyHistorySymbol} from '../server/agy-native-history.js';

const root=process.cwd(),directory=realpathSync(process.env.AGY_LEGACY_FIXTURE||'');
assert(directory.startsWith(realpathSync(tmpdir())+'/pa-agy-legacy-native-'),'Only a private, prepared history fixture is accepted');
const manifest=JSON.parse(readFileSync(join(directory,'fixture.json'),'utf8')) as {root:string;source:string;target:string;members:string[];mounts:Array<{root_id:string;native_id:string;account_id:string;source_account:string;kind:string}>;liveHashes:Record<string,string>};
const data=join(directory,'data'),project=join(directory,'project'),temporary=join(directory,'tmp');
for(const p of [project,temporary])mkdirSync(p,{recursive:true,mode:0o700});
const home=(id:string)=>join(data,'agy-accounts',id),database=(account:string,id:string)=>join(home(account),'.gemini/antigravity-cli/conversations',id+'.db');
const digest=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');
const config=loadConfig({root,dataDir:data}),executable=agyExecutable(config);assert(executable);
const legacyPath=database(manifest.target,manifest.root),legacyHash=digest(legacyPath),store=new Store(data),owners=new AgyNativeOwners(store),shared=new AgySharedHistory(config,store,owners);
store.db.exec('CREATE TABLE IF NOT EXISTS agy_native_lineage(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,from_native TEXT,to_native TEXT,from_account TEXT,to_account TEXT,created_at INTEGER)');
for(const id of manifest.members)owners.record(id,manifest.source,'private-copied-native-fixture');
// Preserve the already-verified native graph from the live application, with
// canonical paths rewritten into the private copies. CLEARED invocation steps
// no longer expose every child; an arbitrary isShared marker is insufficient.
assert(manifest.mounts.length>0);
for(const mount of manifest.mounts){
 assert.equal(mount.root_id,manifest.root);assert(manifest.members.includes(mount.native_id));assert.equal(mount.source_account,manifest.source);assert(['conversations','brain','annotations','annotations-pbtxt'].includes(mount.kind));
 const folder=mount.kind==='annotations-pbtxt'?'annotations':mount.kind,name=mount.native_id+(mount.kind==='conversations'?'.db':mount.kind==='annotations-pbtxt'?'.pbtxt':'');
 store.exec('INSERT INTO agy_native_data_mounts VALUES(?,?,?,?,?,?)',mount.root_id,mount.native_id,mount.account_id,mount.source_account,mount.kind,join(home(mount.source_account),'.gemini/antigravity-cli',folder,name));
}
store.exec('INSERT INTO agy_native_lineage(session_id,from_native,to_native,from_account,to_account,created_at) VALUES(?,?,?,?,?,?)','private-legacy-fixture','private-previous-root',manifest.root,manifest.target,manifest.source,Date.now());
let modelRequests=0;
const model=createServer((_req,res)=>{modelRequests++;res.writeHead(503);res.end('Model calls are not permitted in a history fixture');});
await new Promise<void>(resolve=>model.listen(0,'127.0.0.1',resolve));const port=(model.address() as {port:number}).port;
const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";
const liveData=join(homedir(), 'Library', 'Application Support', 'Pi Anywhere');
const profile='(version 1)(allow default)(deny file-write*)(allow file-write* (subpath '+JSON.stringify(directory)+') (literal "/dev/null"))(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))(deny file-read* (subpath '+JSON.stringify(join(homedir(),'.gemini'))+') (subpath '+JSON.stringify(join(homedir(),'.config/gcloud'))+') (subpath '+JSON.stringify(join(liveData,'agy-accounts'))+'))';
const wrapper=join(directory,'isolated-agy');
writeFileSync(wrapper,'#!/bin/sh\ncase "$HOME" in '+quote(directory)+'/*) ;; *) exit 97;; esac\nexec /usr/bin/sandbox-exec -p '+quote(profile)+' /usr/bin/env -i HOME="$HOME" PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin TMPDIR='+quote(temporary)+' SSH_CONNECTION=pi-anywhere-isolated-history NO_COLOR=1 GEMINI_API_KEY=fixture-only GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:'+port+' HTTP_PROXY=http://127.0.0.1:1 HTTPS_PROXY=http://127.0.0.1:1 ALL_PROXY=http://127.0.0.1:1 NO_PROXY=127.0.0.1,localhost,::1 '+quote(executable)+' "$@"\n',{mode:0o700,flag:'wx'});
// Ordinary graph reads use the existing private fixture controller. The legacy
// snapshot reader deliberately stays production-default: verified admission,
// private raw+WAL copy, online backup, OS sandbox, dummy startup key, no stdin.
shared.native=ctx=>NativeAgyHistoryClient[openIsolatedAgyHistorySymbol]({...ctx,config:{...ctx.config,agyExecutable:wrapper} as any});
const report:any={at:new Date().toISOString(),directory,nativeId:manifest.root,members:manifest.members.length,liveDataChanged:false,realModelRequests:0,checks:[]};
try{
 console.log('NATIVE_LEGACY_STAGE admission-and-private-snapshot');
 await NativeAgyHistoryClient.verifyInstalled(config);
 const moved=await shared.transfer({config,cwd:project,sourceHome:home(manifest.source),targetHome:home(manifest.target),nativeId:manifest.root});
 assert.equal(moved.nativeId,manifest.root);assert.equal(moved.steps,5044);assert.deepEqual(new Set((moved as any).members.map((member:any)=>member.id)),new Set(manifest.members));
 const row=store.one<{state:string;data:string}>('SELECT state,data FROM agy_native_route_archives');assert.equal(row?.state,'committed');const archive=JSON.parse(row!.data),original=archive.entries.find((entry:any)=>entry.path===legacyPath);
 assert(original);assert.equal(digest(original.saved),legacyHash);assert.equal(archive.proof.kind,'native-cleared-prefix');assert.equal(archive.proof.steps,209);assert.equal(archive.proof.clearedSteps,209);
 for(const id of manifest.members){assert(lstatSync(database(manifest.target,id)).isSymbolicLink());assert.equal(realpathSync(database(manifest.target,id)),database(manifest.source,id));}
 report.archiveId=archive.id;report.archiveDirectory=archive.directory;report.proof=archive.proof;report.checks.push('Production snapshot reader verifies all 209 legacy steps while preserving the original database bytes');
 report.checks.push('Legacy root, brain, annotations and sidecars are preserved with a committed reversible archive');
 report.checks.push('All 5044 canonical steps and both descendant trajectories are mounted and natively read back');
 console.log('NATIVE_LEGACY_STAGE first-transfer-verified');
 const returned=await shared.transfer({config,cwd:project,sourceHome:home(manifest.source),targetHome:home(manifest.source),nativeId:manifest.root});
 assert.equal(returned.nativeId,manifest.root);assert.equal(returned.fingerprint,moved.fingerprint);
 const again=await shared.transfer({config,cwd:project,sourceHome:home(manifest.source),targetHome:home(manifest.target),nativeId:manifest.root});
 assert.equal(again.fingerprint,moved.fingerprint);assert.equal(store.all('SELECT id FROM agy_native_route_archives').length,1);
 report.checks.push('Switching back to the owner and returning to the repaired account is idempotent with no extra archive or native fork');
 assert.equal(modelRequests,0);
 for(const[path,hash]of Object.entries(manifest.liveHashes))assert.equal(digest(path),hash,'A live source file changed during the fixture');
 report.checks.push('Live account files remain byte-identical; no credentials are copied and no task/model input is sent');
 report.success=true;console.log('NATIVE_LEGACY_PASS',JSON.stringify(report));
}catch(error){report.success=false;report.error=error instanceof Error?error.message:String(error);console.error('NATIVE_LEGACY_FAILED',error);process.exitCode=1;}
finally{report.simulatedModelRequests=modelRequests;writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2),{mode:0o600});store.db.close();await new Promise<void>(resolve=>model.close(()=>resolve()));}
