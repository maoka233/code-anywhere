#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {mkdirSync,cpSync,copyFileSync,existsSync,symlinkSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
const root=resolve(import.meta.dirname,'..'),candidate=join(root,'.wb-agy-20261004/release');
mkdirSync(candidate,{recursive:true});
function run(args){execFileSync(process.execPath,args,{cwd:root,stdio:'inherit',timeout:180000});}
run(['scripts/check-pi-ui-phase-bridge.mjs']);
run(['node_modules/typescript/bin/tsc','--noEmit','--pretty','false']);
run(['node_modules/vite/bin/vite.js','build','--outDir',join(candidate,'dist/web')]);
run(['node_modules/typescript/bin/tsc','-p','tsconfig.server.json','--outDir',join(candidate,'dist'),'--pretty','false']);
for(const file of ['package.json','package-lock.json','AGENTS.md'])copyFileSync(join(root,file),join(candidate,file));
cpSync(join(root,'scripts'),join(candidate,'scripts'),{recursive:true});
if(!existsSync(join(candidate,'node_modules')))symlinkSync(join(root,'node_modules'),join(candidate,'node_modules'));
writeFileSync(join(candidate,'candidate.json'),JSON.stringify({source:root,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),builtAt:new Date().toISOString(),scope:'candidate only; live repo/dist remains untouched'},null,2)+'\n');
console.log('CANDIDATE',candidate);
