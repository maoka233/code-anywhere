import {join} from 'node:path';
import {existsSync,copyFileSync,chmodSync} from 'node:fs';
import {type Config,atomicJson,readJson} from './config.js';
import type {ExecutionPolicy} from '../shared/model-settings.js';
export const defaultExecution:ExecutionPolicy={maxRetries:1,requestTimeoutMs:180000,idleTimeoutMs:120000};
export function executionPolicy(config:Config):ExecutionPolicy {return {...defaultExecution,...config.execution};}
/** Use Pi's own retry/timeout implementation, never wrap its agent loop in another retry loop. */
export function applyExecutionPolicy(config:Config):void {
  const policy=executionPolicy(config),path=join(config.agentDir,'settings.json'),previous=readJson<any>(path,{});
  const next={...previous,httpIdleTimeoutMs:policy.idleTimeoutMs,retry:{...previous.retry,enabled:policy.maxRetries>0,maxRetries:policy.maxRetries,baseDelayMs:2000,maxAgentDelayMs:10000,provider:{...previous.retry?.provider,timeoutMs:policy.requestTimeoutMs,maxRetries:0,maxRetryDelayMs:10000}}};
  if(JSON.stringify(previous)===JSON.stringify(next))return;
  const backup=join(config.agentDir,'settings.before-reliability-update.json');
  if(existsSync(path)&&!existsSync(backup)){copyFileSync(path,backup);chmodSync(backup,0o600);}
  atomicJson(path,next);
}
