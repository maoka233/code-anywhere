/** Application-scoped outbound HTTP(S) policy. No model protocol conversion,
 * TLS interception, global OS proxy edits, or fail-open alternative route. */
const proxyKeys=['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'] as const;
export const localBypass='localhost,127.0.0.1,::1,[::1]';
export function networkEnvironment(base:NodeJS.ProcessEnv=process.env,policy:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  const env={...base},raw=policy.PI_ANYWHERE_PROXY_URL;
  if(raw===undefined){if(policy.PI_ANYWHERE_EGRESS==='wn')throw Error('固定 wn 出口缺少代理地址，拒绝回退到系统线路');return env;}
  let url:URL;try{url=new URL(raw);}catch{throw Error('Pi Anywhere 出口代理地址无效');}
  if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!url.port||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Pi Anywhere 固定出口必须使用无凭据的本机 HTTP 代理端口');
  const proxy=url.origin;
  for(const key of proxyKeys)env[key]=proxy;
  env.NO_PROXY=localBypass;env.no_proxy=localBypass;env.NODE_USE_ENV_PROXY='1';
  env.PI_ANYWHERE_PROXY_URL=proxy;env.PI_ANYWHERE_EGRESS=policy.PI_ANYWHERE_EGRESS||'configured';
  return env;
}
export function networkPolicy(env:NodeJS.ProcessEnv=process.env){
  const configured=env.PI_ANYWHERE_PROXY_URL!==undefined;
  return {configured,target:configured?(env.PI_ANYWHERE_EGRESS||'configured'):'system',proxy:configured?networkEnvironment(env,env).HTTPS_PROXY:undefined,
    scope:'Pi Anywhere host and native-engine HTTP(S), OAuth and account checks; loopback stays local',failOpen:false};
}
/** Node reads its native proxy environment at startup. Refuse a half-configured
 * host instead of presenting it as protected when fetch still uses system egress. */
export function assertNetworkBootstrap(env:NodeJS.ProcessEnv=process.env){
  if(env.PI_ANYWHERE_PROXY_URL===undefined&&env.PI_ANYWHERE_EGRESS!=='wn')return;
  const expected=networkEnvironment(env,env);
  for(const key of [...proxyKeys,'NO_PROXY','no_proxy','NODE_USE_ENV_PROXY'])if(env[key]!==expected[key])throw Error('固定出口启动环境不完整：'+key+'；请通过已配置的 Pi Anywhere 启动服务运行');
}
