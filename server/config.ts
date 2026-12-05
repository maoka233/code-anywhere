import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import type { ExecutionPolicy } from '../shared/model-settings.js';
export interface Config { execution?: ExecutionPolicy; modelDefaults?: Record<string,string>; dataDir: string; port: number; host: string; publicOrigin: string; publicOriginAliases?: string[]; agentDir: string; defaultProvider: string; defaultModel: string; defaultThinking: string; maxActive: number; idleMs: number; piCli: string; root: string }
export const root = resolve(import.meta.dirname, '..', ...(import.meta.dirname.endsWith('/dist/server') ? ['..'] : []));
export function readPiVersion(config?: Pick<Config, 'piCli'>): string {
  try {
    const cli = config?.piCli || join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');
    const pkg = JSON.parse(readFileSync(resolve(dirname(cli), '../../package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version)) return pkg.version;
  } catch {}
  return '0.86.1';
}
export function atomicJson(path: string, value: unknown) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2)+'\n', {mode:0o600});
  renameSync(temp,path); chmodSync(path,0o600);
}
export function readJson<T>(path: string, fallback: T): T {
  try { return JSON.parse(readFileSync(path,'utf8')); } catch (e: any) { if(e.code==='ENOENT') return fallback; throw e; }
}
export function loadConfig(overrides: Partial<Config> = {}): Config {
  const dataDir=overrides.dataDir || process.env.PI_ANYWHERE_DATA || join(homedir(),process.platform==='darwin'?'Library/Application Support/Pi Anywhere':'.local/share/pi-anywhere');
  mkdirSync(dataDir,{recursive:true,mode:0o700}); chmodSync(dataDir,0o700);
  const local=readJson<Partial<Config>>(join(dataDir,'config.json'),{});
  const config: Config={dataDir,port:Number(process.env.PORT || 4317),host:'127.0.0.1',publicOrigin:'',agentDir:join(dataDir,'agent'),defaultProvider:'',defaultModel:'',defaultThinking:'off',maxActive:3,idleMs:180000,piCli:join(root,'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),root,...local,...overrides};
  // Installed immutable releases may pin code/assets independently of the
  // persistent user configuration and provider/session directories.
  if(!overrides.root&&process.env.PI_ANYWHERE_RELEASE_ROOT)config.root=resolve(process.env.PI_ANYWHERE_RELEASE_ROOT);
  if(!['127.0.0.1','::1'].includes(config.host)) throw new Error('Pi Anywhere must bind to loopback. Use the authenticated HTTPS tunnel for remote access.');
  if(config.publicOrigin) config.publicOrigin=new URL(config.publicOrigin).origin;
  if(config.publicOriginAliases!==undefined&&!Array.isArray(config.publicOriginAliases))throw new Error('Public origin aliases must be an explicit list of HTTPS origins.');
  config.publicOriginAliases=[...new Set((config.publicOriginAliases||[]).map(origin=>{
    if(typeof origin!=='string')throw new Error('Public origin aliases must be HTTPS origins.');
    const url=new URL(origin);
    if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Public origin aliases must be exact HTTPS origins without credentials, paths, query strings or fragments.');
    return url.origin;
  }))].filter(origin=>origin!==config.publicOrigin);
  for(const dir of ['agent','sessions','uploads','daily','logs']) mkdirSync(join(dataDir,dir),{recursive:true,mode:0o700});
  return config;
}
