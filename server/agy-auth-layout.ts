import {lstatSync} from 'node:fs';import {join} from 'node:path';
/** Metadata-only diagnosis of the installed CLI's two independent stores.
 * This never opens, copies, parses, relocates or rewrites credential contents. */
export function hasOnlyCdeCredential(home:string):boolean {
 const present=(path:string)=>{try{return lstatSync(path);}catch(e:any){if(e.code==='ENOENT')return undefined;throw e;}};
 const source=present(join(home,'.gemini/jetski-standalone-oauth-token'));
 const native=present(join(home,'.gemini/antigravity-cli/antigravity-oauth-token'));
 return !!source?.isFile()&&!source.isSymbolicLink()&&source.size>0&&!native;
}
export const credentialStoreMismatch='Google 授权已保存，但普通 agy 使用的原生凭据目录尚未就绪（credential store mismatch）。此账号暂停调用；请点“完成原生 CLI 登录”使用新的官方链接补全，不要重复提交旧授权码。';
