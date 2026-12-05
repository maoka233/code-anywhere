import {writeFileSync,chmodSync} from 'node:fs';import {join} from 'node:path';
export const fixtureLoginUrl='https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture-client&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&code_challenge=fixture-pkce&code_challenge_method=S256&state=fixture-state';
/** Synthetic normal interactive CLI. No public network or real credential. */
export function makeOAuthFixture(directory:string){
 const executable=join(directory,'agy-oauth-fixture.mjs'),modeFile=join(directory,'mode.txt');writeFileSync(modeFile,'success');
 writeFileSync(executable,'#!'+process.execPath+'\n'+`
import {readFileSync,writeFileSync,appendFileSync,mkdirSync,existsSync} from 'node:fs';import {join} from 'node:path';import {createInterface} from 'node:readline';
const mode=readFileSync(${JSON.stringify(modeFile)},'utf8').trim(),home=process.env.HOME,args=process.argv.slice(2),runtime=join(home,'.gemini/antigravity-cli/antigravity-oauth-token');
const email=mode==='wrong-email'?'different@example.com':'signed.in@example.com';
const identityLog=()=>{const index=args.indexOf('--log-file');if(index>=0&&mode!=='no-email')writeFileSync(args[index+1],'I1005 17:01:22.633276       1 server_oauth.go:198] applyAuthResult: email='+email+', authMethod=consumer\\nI1005 17:01:22.633302       1 server_oauth.go:203] OAuth: authenticated successfully as '+email+'\\n',{mode:0o600});};
if(args[0]==='--version'){console.log('1.2.17');process.exit(0);}
if(process.env.AGY_CLI_CDE_AUTH_ACTION==='check'){console.log('Already authenticated as '+email+'.');process.exit(0);}
if(args[0]==='models'){if(!existsSync(runtime)){console.error('Please sign in to view available models');process.exit(1);}console.log('gemini-fixture\\tGemini fixture');process.exit(0);}
if(args.includes('/quota')){if(!existsSync(runtime)){console.error('authentication required');process.exit(1);}identityLog();console.log(JSON.stringify({status:'SUCCESS',num_turns:0,usage:{total_tokens:0},command:{name:'usage',data:{groups:[{name:'Gemini Models',buckets:[{window:'5h',remaining_fraction:1},{window:'weekly',remaining_fraction:1}]}]}}}));process.exit(0);}
if(process.env.AGY_CLI_CDE_AUTH_ACTION||args.length){console.error('Use normal CLI without the CDE entry');process.exit(8);}
if(process.env.GEMINI_API_KEY||process.env.JETSKI_OAUTH_TOKEN)process.exit(9);
if(mode==='no-url'){setInterval(()=>{},1000);}else{
 const input=createInterface({input:process.stdin});let stage=0;
 console.log('Select login method:\\n > 1. Google OAuth\\n2. Use a Google Cloud project');
 input.on('line',line=>{
  if(stage===0){stage=1;process.stdout.write('\\u001b[36m'+${JSON.stringify(fixtureLoginUrl)}+'\\u001b[0m\\nEnter the authorization code: ');return;}
  appendFileSync(join(home,'fixture-submissions.log'),'submitted\\n');stage++;
  if(mode==='hang')return;
  if(mode==='invalid'){console.error('Authentication failed: invalid_grant; code='+line+' access_token=ya29.FIXTURE_SECRET_DO_NOT_LEAK');process.exit(1);}
  if(mode==='network'){console.error('Authentication failed: TLS handshake timeout; code='+line);process.exit(1);}
  if(mode==='no-save'){console.log('Authentication successful');process.exit(0);}
  const complete=()=>{mkdirSync(join(home,'.gemini/antigravity-cli'),{recursive:true});if(mode==='store-mismatch')writeFileSync(join(home,'.gemini/jetski-standalone-oauth-token'),'SYNTHETIC_CDE_ONLY',{mode:0o600});else writeFileSync(runtime,'SYNTHETIC_NATIVE_CREDENTIAL_NOT_A_SECRET',{mode:0o600});console.log('Authenticated as '+email);if(mode==='store-mismatch')process.exit(0);};
  if(mode==='delayed')setTimeout(complete,700);else complete();
 });
}
`);chmodSync(executable,0o700);return {executable,mode:(value:string)=>writeFileSync(modeFile,value)};
}
