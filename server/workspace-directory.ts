import {accessSync,constants,mkdirSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {HttpError} from './manager.js';

/** Only an explicit, validated add-workspace request may create directories.
 * Never use this in session startup or restore: a removed directory must not
 * silently reappear. Existing contents and filesystem permissions are retained.
 */
export function ensureWorkspaceDirectory(input:string):string {
  if(!isAbsolute(input))throw new HttpError(400,'请输入 Mac 上的绝对目录路径，例如 /Users/你的用户名/githubproject/项目');
  if(/[\x00-\x1f\x7f]/.test(input))throw new HttpError(400,'目录路径不能包含换行或其他控制字符');
  let creating=false;
  try {
    try {
      if(!statSync(input).isDirectory())throw new HttpError(400,'这个路径已被文件占用，请填写目录路径；原文件未改动');
    } catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      creating=true;
      // Recursive mkdir tolerates a simultaneous creator, but does not replace
      // files or dangling symlinks. Do not delete partial/new dirs on failure.
      mkdirSync(input,{recursive:true});
    }
    const path=realpathSync(input);
    if(!statSync(path).isDirectory())throw new HttpError(400,'这个路径不是目录；已有文件未改动');
    accessSync(path,constants.R_OK|constants.X_OK);
    return path;
  } catch(error) {
    if(error instanceof HttpError)throw error;
    const code=(error as NodeJS.ErrnoException).code;
    if(code==='EACCES'||code==='EPERM')throw new HttpError(403,creating?'无法创建目录：没有父目录的写入或访问权限，请检查 Mac 上的目录权限':'无法读取或进入这个目录，请检查 Mac 上的目录权限');
    if(code==='EROFS')throw new HttpError(403,'无法创建目录：所在磁盘是只读的，请换一个可写位置');
    if(code==='EEXIST'||code==='ENOTDIR')throw new HttpError(400,'目录路径或其中的父路径已被文件或无效链接占用；已有内容未改动');
    if(code==='ELOOP')throw new HttpError(400,'目录路径包含循环符号链接，请使用实际目录路径');
    if(code==='ENOENT')throw new HttpError(400,'目录或其链接目标不可用，无法创建，请检查完整路径');
    if(code==='ENAMETOOLONG')throw new HttpError(400,'目录路径或目录名称过长，请缩短后重试');
    if(code==='ENOSPC'||code==='EDQUOT')throw new HttpError(507,'无法创建目录：磁盘空间或存储配额不足');
    throw new HttpError(500,'准备工作区目录失败，请检查目录和磁盘状态后重试');
  }
}
