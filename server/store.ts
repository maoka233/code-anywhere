import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { Run, Session, Workspace, WireEvent, Attachment, RunState } from '../shared/types.js';
export const uid = () => randomUUID();
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export class Store {
  db: DatabaseSync;
  workspaceMutations=new Set<string>();
  constructor(dataDir: string) {
    this.db=new DatabaseSync(join(dataDir,'state.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,path TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),title TEXT NOT NULL,pi_path TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,thinking TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(operation_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,payload_hash TEXT NOT NULL,type TEXT NOT NULL,run_id TEXT,status TEXT NOT NULL,result TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),operation_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,message TEXT NOT NULL,attachments TEXT NOT NULL DEFAULT '[]',started_at INTEGER,ended_at INTEGER,error TEXT,created_at INTEGER NOT NULL,baseline TEXT,changes TEXT);
      CREATE INDEX IF NOT EXISTS runs_session ON runs(session_id,created_at);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,run_id TEXT,type TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id,seq);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,name TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,last_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),name TEXT NOT NULL,path TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pairing(code_hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS session_model_preferences(session_id TEXT NOT NULL REFERENCES sessions(id),provider TEXT NOT NULL,model TEXT NOT NULL,thinking TEXT NOT NULL,PRIMARY KEY(session_id,provider,model));
      CREATE TABLE IF NOT EXISTS session_branches(session_id TEXT PRIMARY KEY REFERENCES sessions(id),parent_id TEXT NOT NULL REFERENCES sessions(id),entry_id TEXT NOT NULL,kind TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS revision_operations(operation_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,payload_hash TEXT NOT NULL,child_id TEXT NOT NULL,state TEXT NOT NULL,run_id TEXT NOT NULL,error TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS native_run_payloads(run_id TEXT PRIMARY KEY REFERENCES runs(id),payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deleted_sessions(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,deleted_at INTEGER NOT NULL,preserved_branches INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS retired_operations(operation_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS deletion_storage(session_id TEXT PRIMARY KEY,removed_files INTEGER NOT NULL,removed_bytes INTEGER NOT NULL,preserved_files INTEGER NOT NULL,missing_files INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS managed_file_cleanup(path TEXT PRIMARY KEY,kind TEXT NOT NULL,owner_id TEXT NOT NULL,fingerprint TEXT NOT NULL,bytes INTEGER NOT NULL,attempts INTEGER NOT NULL,error_code TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS message_versions(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,group_id TEXT NOT NULL,entry_id TEXT,leaf_id TEXT NOT NULL,role TEXT NOT NULL,kind TEXT NOT NULL,run_id TEXT,created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS message_versions_session ON message_versions(session_id,group_id);
      CREATE TABLE IF NOT EXISTS run_history_heads(run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,leaf_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS version_switch_operations(operation_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,payload_hash TEXT NOT NULL,state TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS deleted_workspaces(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,digest TEXT NOT NULL,deleted_at INTEGER NOT NULL,receipt TEXT NOT NULL);
      PRAGMA user_version=6;`);
  }
  all<T>(sql: string,...args: any[]): T[] { return this.db.prepare(sql).all(...args) as T[]; }
  one<T>(sql: string,...args: any[]): T | undefined { return this.db.prepare(sql).get(...args) as T|undefined; }
  exec(sql:string,...args:any[]) { return this.db.prepare(sql).run(...args); }
  transaction<T>(fn:()=>T):T { this.db.exec('BEGIN IMMEDIATE'); try{const out=fn();this.db.exec('COMMIT');return out;}catch(e){this.db.exec('ROLLBACK');throw e;} }
  workspaces(){return this.all<Workspace>('SELECT * FROM workspaces ORDER BY created_at,id');}
  workspace(id:string){return this.one<Workspace>('SELECT * FROM workspaces WHERE id=?',id);}
  assertWorkspaceMutable(id:string){
    if(this.workspaceMutations.has(id))throw Object.assign(new Error('工作区正在删除，请稍后'),{statusCode:409});
    if(!this.workspace(id))throw Object.assign(new Error('工作区不存在或已移除'),{statusCode:404});
  }
  sessionCounts(){return {active:Number(this.one<any>('SELECT COUNT(*) n FROM sessions WHERE archived=0')?.n||0),archived:Number(this.one<any>('SELECT COUNT(*) n FROM sessions WHERE archived=1')?.n||0)};}
  lineage(id:string){const link=this.one<any>('SELECT * FROM session_branches WHERE session_id=?',id);const root=link?.parent_id||id;return {parent:link?this.session(link.parent_id)||null:null,kind:link?.kind,entryId:link?.entry_id,branches:this.all<Session>('SELECT s.* FROM sessions s JOIN session_branches b ON b.session_id=s.id WHERE b.parent_id=? ORDER BY s.created_at',root)};}
  sessions(archived=false){return this.all<Session>('SELECT * FROM sessions WHERE archived=? ORDER BY updated_at DESC',Number(archived));}
  session(id:string){return this.one<Session>('SELECT * FROM sessions WHERE id=?',id);}
  run(id:string):Run|undefined{const r=this.one<any>('SELECT * FROM runs WHERE id=?',id);return r?{...r,attachments:JSON.parse(r.attachments)}:undefined;}
  runs(sessionId?:string){return this.all<any>(sessionId?'SELECT * FROM runs WHERE session_id=? ORDER BY created_at DESC LIMIT 100':'SELECT * FROM runs ORDER BY created_at DESC LIMIT 1000',...(sessionId?[sessionId]:[])).map(r=>({...r,attachments:JSON.parse(r.attachments)})) as Run[];}
  setRun(id:string,state:RunState,error?:string){ const terminal=['completed','failed','cancelled','interrupted'].includes(state); this.exec('UPDATE runs SET state=?,ended_at=?,error=? WHERE id=?',state,terminal?Date.now():null,error||null,id); }
  attachments(sessionId:string){return this.all<Attachment>('SELECT * FROM uploads WHERE session_id=? ORDER BY created_at',sessionId);}
  cursor(){return Number(this.one<any>('SELECT COALESCE(MAX(seq),0) AS seq FROM events')?.seq||0);}
  events(after:number,limit=500){return this.all<any>('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT ?',after,limit).map(r=>({...r,data:JSON.parse(r.data)})) as WireEvent[];}
  append(sessionId:string|null,runId:string|null,type:string,data:any):WireEvent {const now=Date.now();const r=this.exec('INSERT INTO events(session_id,run_id,type,data,created_at) VALUES(?,?,?,?,?)',sessionId,runId,type,JSON.stringify(data),now);return {seq:Number(r.lastInsertRowid),session_id:sessionId,run_id:runId,type,data,created_at:now};}
  recover(){this.exec("UPDATE version_switch_operations SET state='interrupted' WHERE state='preparing'");this.exec("UPDATE runs SET state='interrupted',ended_at=?,error='宿主中断；未自动重放，请检查实际结果后继续。' WHERE state IN ('queued','starting','running','retrying','waiting_for_user','cancelling')",Date.now());this.exec("UPDATE commands SET status='interrupted' WHERE status IN ('received','dispatching','accepted')");this.exec("UPDATE revision_operations SET state='interrupted' WHERE state='preparing'");this.exec("DELETE FROM native_run_payloads WHERE run_id IN (SELECT id FROM runs WHERE state='interrupted')");}
  prune(){const max=this.cursor();this.exec('DELETE FROM events WHERE seq<? OR created_at<?',Math.max(0,max-50000),Date.now()-7*86400000);}
  close(){this.db.close();}
}
