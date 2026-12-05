import {existsSync,lstatSync,realpathSync,readFileSync,writeFileSync,renameSync,mkdirSync,readdirSync,statSync,copyFileSync} from 'node:fs';
import {join,resolve,dirname,sep} from 'node:path';
import {homedir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import type {Config} from './config.js';
import {HttpError} from './manager.js';
import type {AgyDocument,AgyDocumentView} from '../shared/agy-controls.js';
export const KEEP_SECRET='__PI_ANYWHERE_KEEP_SECRET__';
const MAX=256*1024;
export const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
export function agyHome(config:Config):string{return (config as Config&{agyHome?:string}).agyHome||homedir();}
const plain=(value:any)=>!!value&&typeof value==='object'&&!Array.isArray(value);
const secretKey=/(?:api.?key|token|password|secret|authorization|credential|cookie)/i;
/** Mask in the browser; the exact same marker means retain the current value on save. */
export function maskSecrets(value:any,key='',opaque=false):any {
  if(typeof value==='string'&&(opaque||secretKey.test(key)||/\b(?:sk-[\w-]{12,}|AIza[\w-]{20,}|Bearer\s+\S+)/i.test(value)))return value?KEEP_SECRET:value;
  if(Array.isArray(value))return value.map(v=>maskSecrets(v,key,opaque));
  if(plain(value))return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,maskSecrets(v,k,opaque||['env','headers','oauth'].includes(key))]));
  return value;
}
export function restoreSecrets(value:any,old:any):any {
  if(value===KEEP_SECRET){if(typeof old!=='string')throw new HttpError(400,'保留密钥标记没有对应的原值');return old;}
  if(Array.isArray(value))return value.map((v,i)=>restoreSecrets(v,old?.[i]));
  if(plain(value))return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,restoreSecrets(v,old?.[k])]));
  return value;
}
export function documentKind(path:string):string {
  if(path.endsWith('SKILL.md')||path.endsWith('skills.json'))return 'skills';
  if(/(?:^|\/)agents(?:\/|\.json)/.test(path))return 'agents';
  if(/(?:^|\/)(?:rules(?:\/|\.json)|AGENTS\.md|GEMINI\.md)/.test(path))return 'rules';
  if(path.endsWith('mcp_config.json'))return 'mcp';
  if(path.endsWith('hooks.json'))return 'hooks';
  return 'config';
}
export class AgyDocuments {
  readonly roots:Record<AgyDocument['scope'],string>;
  constructor(readonly config:Config,readonly cwd:string){const home=agyHome(config);this.roots={workspace:realpathSync(cwd),shared:join(home,'.gemini/config'),cli:join(home,'.gemini/antigravity-cli')};}
  private allowed(scope:AgyDocument['scope'],path:string):boolean {
    if(path.includes('\\')||path.split('/').some(s=>s==='..'||s==='.'||!s)||path.startsWith('/'))return false;
    let name=path;if(scope==='workspace'){if(['AGENTS.md','GEMINI.md'].includes(path))return true;if(!path.startsWith('.agents/'))return false;name=path.slice(8);}
    if(scope==='cli'&&['mcp_config.json','hooks.json'].includes(name))return false;
    if(['AGENTS.md','GEMINI.md','mcp_config.json','hooks.json','rules.json','skills.json','agents.json'].includes(name))return true;
    if(scope==='cli'&&name==='settings.json')return true;
    return /^(?:rules|agents)\/[a-zA-Z0-9_-]+\.md$/.test(name)||/^agents\/[a-zA-Z0-9_-]+\/agent\.md$/.test(name)||/^skills\/[a-zA-Z0-9_-]+\/SKILL\.md$/.test(name);
  }
  path(scope:AgyDocument['scope'],name:string):string {
    if(!this.roots[scope]||!this.allowed(scope,name))throw new HttpError(400,'只支持原生约定的配置、规则、技能和 Agent 文件');
    const root=this.roots[scope],file=join(root,name);
    // Refuse symlink components, including not-yet-created targets, instead of
    // following a configuration link into unrelated files during a save.
    for(let part=file;;part=dirname(part)){
      if(existsSync(part)&&lstatSync(part).isSymbolicLink())throw new HttpError(409,'此配置经过符号链接，请在原生环境维护，未改写目标');
      if(part===(scope==='workspace'?root:resolve(agyHome(this.config)))||dirname(part)===part)break;
    }
    return file;
  }
  read(scope:AgyDocument['scope'],path:string):AgyDocumentView {
    const file=this.path(scope,path),exists=existsSync(file),size=exists?statSync(file).size:0;
    if(exists&&(!statSync(file).isFile()||size>MAX))throw new HttpError(400,'配置不是普通文件或超过 256 KB');
    const raw=exists?readFileSync(file,'utf8'):path.endsWith('.json')?'{}\n':'';
    let content=raw,secretsMasked=false;
    if(path.endsWith('.json')){try{const value=JSON.parse(raw),masked=maskSecrets(value);content=JSON.stringify(masked,null,2)+'\n';secretsMasked=JSON.stringify(value)!==JSON.stringify(masked);}catch{if(/(?:api.?key|token|password|secret|authorization)\s*["']?\s*:/i.test(raw))throw new HttpError(409,'该 JSON 无法解析且可能包含凭据，请先在原生环境修复');}}
    return {scope,path,kind:documentKind(path),exists,bytes:size,content,revision:exists?digest(raw):'missing',secretsMasked};
  }
  catalog():{documents:AgyDocument[];truncated:boolean} {
    const items:AgyDocument[]=[],seen=new Set<string>();let truncated=false;
    const add=(scope:AgyDocument['scope'],name:string)=>{if(items.length>=400){truncated=true;return;}const key=scope+':'+name;if(seen.has(key)||!this.allowed(scope,name))return;seen.add(key);try{const file=this.path(scope,name),exists=existsSync(file),s=exists?statSync(file):null;if(s&&!s.isFile())return;items.push({scope,path:name,kind:documentKind(name),exists,bytes:s?.size||0});}catch{items.push({scope,path:name,kind:documentKind(name),exists:true,bytes:0,readOnly:true});}};
    for(const scope of ['workspace','shared','cli'] as const){const prefix=scope==='workspace'?'.agents/':'';
      for(const name of ['mcp_config.json','hooks.json','skills.json','rules.json','agents.json'])add(scope,prefix+name);
      for(const name of ['AGENTS.md','GEMINI.md'])add(scope,name);
      if(scope==='cli')add(scope,'settings.json');
      for(const kind of ['skills','rules','agents']){const dir=join(this.roots[scope],prefix,kind);if(!existsSync(dir)||lstatSync(dir).isSymbolicLink())continue;
        const entries=readdirSync(dir,{withFileTypes:true});if(entries.length>400)truncated=true;
        for(const item of entries.slice(0,400)){if(item.isFile())add(scope,prefix+kind+'/'+item.name);else if(item.isDirectory()&&kind!=='rules')add(scope,prefix+kind+'/'+item.name+'/'+(kind==='skills'?'SKILL.md':'agent.md'));}
      }
    }
    return {documents:items,truncated};
  }
  save(scope:AgyDocument['scope'],path:string,content:string,revision:string):AgyDocumentView {
    if(Buffer.byteLength(content)>MAX)throw new HttpError(400,'配置不能超过 256 KB');
    const file=this.path(scope,path),exists=existsSync(file),raw=exists?readFileSync(file,'utf8'):'';
    if((exists?digest(raw):'missing')!==revision)throw new HttpError(409,'文件已被其他操作修改，请重新读取；没有覆盖新内容');
    let next=content;
    if(path.endsWith('.json')){
      let parsed:any,old:any;try{parsed=JSON.parse(content);old=raw?JSON.parse(raw):{};}catch{throw new HttpError(400,'JSON 格式无效，原文件未修改');}
      if(!plain(parsed))throw new HttpError(400,'配置根节点必须是对象');
      parsed=restoreSecrets(parsed,old);
      if(path.endsWith('hooks.json')&&JSON.stringify(parsed['pi-anywhere-agy'])!==JSON.stringify(old['pi-anywhere-agy']))throw new HttpError(409,'手机确认桥接由应用维护，请只修改其他 Hooks');
      if(path.endsWith('mcp_config.json')){
        if(parsed.mcpServers!==undefined&&!plain(parsed.mcpServers))throw new HttpError(400,'mcpServers 必须是对象');
        for(const [name,server] of Object.entries(parsed.mcpServers||{}) as [string,any][]){if(!plain(server)||!(server.command||server.serverUrl||old.mcpServers?.[name]?.url))throw new HttpError(400,'MCP '+name+' 缺少 command 或 serverUrl');if(server.args!==undefined&&(!Array.isArray(server.args)||server.args.some((a:any)=>typeof a!=='string')))throw new HttpError(400,'MCP args 必须是字符串数组');}
      }
      if(path==='settings.json'&&parsed.permissions!==undefined){if(!plain(parsed.permissions))throw new HttpError(400,'permissions 必须是对象');for(const kind of ['allow','deny','ask']){const rules=parsed.permissions[kind];if(rules!==undefined&&(!Array.isArray(rules)||rules.some((s:any)=>typeof s!=='string'||!/^[a-z_]+\(.+\)$/.test(s))))throw new HttpError(400,'权限规则须使用 action(target) 格式');}}
      next=JSON.stringify(parsed,null,2)+'\n';
    }else if(/\/(?:rules|agents)\/|^(?:rules|agents)\/|SKILL\.md$/.test(path)){
      if(!/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(next))throw new HttpError(400,'该原生自定义文件需要 YAML frontmatter');
    }
    const backup=join(this.config.dataDir,'backups','agy-config');mkdirSync(backup,{recursive:true,mode:0o700});
    if(exists){const target=join(backup,Date.now()+'-'+randomUUID()+'.bak');writeFileSync(target,raw,{mode:0o600});}
    mkdirSync(dirname(file),{recursive:true,mode:0o700});this.path(scope,path);
    if((existsSync(file)?digest(readFileSync(file,'utf8')):'missing')!==revision)throw new HttpError(409,'保存前文件再次发生变化，未覆盖');
    const temp=file+'.pa-'+randomUUID()+'.tmp';writeFileSync(temp,next,{mode:exists?statSync(file).mode&0o777:0o600});renameSync(temp,file);
    return this.read(scope,path);
  }
}
