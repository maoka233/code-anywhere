import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
export async function gitView(cwd:string){try{const [status,diff]=await Promise.all([exec('git',['status','--porcelain=v1','--untracked-files=normal'],{cwd,timeout:5000,maxBuffer:150000}),exec('git',['diff','--no-ext-diff','--no-textconv','HEAD','--'],{cwd,timeout:5000,maxBuffer:300000})]);return {available:true,status:status.stdout,diff:diff.stdout};}catch{return {available:false,status:'',diff:''};}}
