import {z} from 'zod';

export const agyLaunchSchema=z.object({
  mode:z.enum(['','auto','plan','accept-edits']).default(''),
  agent:z.string().trim().max(160).regex(/^[a-zA-Z0-9_.:/-]*$/).default(''),
  sandbox:z.boolean().default(false),
  directories:z.array(z.string().trim().min(1).max(4000)).max(12).default([]),
  schema:z.string().trim().max(32000).default(''),
}).strict().superRefine((value,ctx)=>{
  if(!value.schema)return;
  try{const schema=JSON.parse(value.schema);if(!schema||Array.isArray(schema)||schema.type!=='object')throw Error();}
  catch{ctx.addIssue({code:'custom',path:['schema'],message:'结构化输出必须是根类型为 object 的有效 JSON Schema。'});}
});
export type AgyLaunchOptions=z.infer<typeof agyLaunchSchema>;
export const defaultAgyLaunch=():AgyLaunchOptions=>({mode:'',agent:'',sandbox:false,directories:[],schema:''});
export type AgyPanel='commands'|'accounts'|'launch'|'mcp'|'plugins'|'skills'|'rules'|'agents'|'hooks'|'permissions'|'config'|'tasks'|'context'|'files'|'usage'|'capabilities';
export const agyPanels:Array<{id:AgyPanel;name:string;description:string}>=[
  {id:'commands',name:'命令',description:'查找功能，不把控制命令发送给模型'},
  {id:'accounts',name:'账号',description:'登录、额度与多账号自动路由'},
  {id:'launch',name:'执行设置',description:'计划模式、Agent、沙箱、多目录与 JSON 输出'},
  {id:'mcp',name:'MCP',description:'管理原生服务器配置与启停'},
  {id:'plugins',name:'插件',description:'原生插件列表、安装、启停和卸载'},
  {id:'skills',name:'技能',description:'查看、编辑和新建 SKILL.md'},
  {id:'rules',name:'规则',description:'项目与全局规则、记忆文件'},
  {id:'agents',name:'Agent',description:'自定义 Agent 定义与原生列表'},
  {id:'hooks',name:'Hooks',description:'原生生命周期扩展，保留手机桥接'},
  {id:'permissions',name:'权限规则',description:'原生允许、拒绝、询问规则'},
  {id:'config',name:'原生配置',description:'编辑约定配置文件，保留未知字段'},
  {id:'tasks',name:'任务',description:'子代理、后台执行、待确认和记录'},
  {id:'context',name:'上下文',description:'原生检查点、工具和实际用量'},
  {id:'files',name:'文件与差异',description:'浏览文件与 Git 改动，生成反馈草稿'},
  {id:'usage',name:'额度',description:'按需读取官方额度，不启动模型任务'},
  {id:'capabilities',name:'能力范围',description:'已接入能力与尚无原生接口的操作'},
];
export const agyReadQueries=['help','config','permissions','hooks','usage','quota','credits','model','effort','skills','changelog','models','agents','plugins'] as const;
export type AgyReadQuery=typeof agyReadQueries[number];
export interface AgyQueryResult {ok:boolean;query:string;data?:unknown;output?:string;error?:string;authenticationRequired?:boolean;at:number;agentTurnStarted:boolean;}
export interface AgyDocument {scope:'workspace'|'shared'|'cli';path:string;kind:string;exists:boolean;bytes:number;readOnly?:boolean;}
export interface AgyDocumentView extends AgyDocument {content:string;revision:string;secretsMasked:boolean;}
export interface AgyControlCatalog {documents:AgyDocument[];truncated:boolean;scopes:Record<string,string>;launch:AgyLaunchOptions;nativeId:string|null;}
export type AgyUiCommand={kind:'history'}|{kind:'panel';panel:AgyPanel;query?:AgyReadQuery}|{kind:'setting';key:'model'|'effort'|'mode';value:string}|{kind:'unsupported';message:string};
export function parseAgyUiCommand(text:string):AgyUiCommand|null {
  const match=text.trim().match(/^\/(\S+)(?:\s+([\s\S]*))?$/);if(!match)return null;
  const name=match[1].toLowerCase(),arg=(match[2]||'').trim();
  if(['rewind','undo'].includes(name)&&!arg)return {kind:'history'};
  if(['model','effort','mode'].includes(name)&&arg)return {kind:'setting',key:name as 'model'|'effort'|'mode',value:arg};
  if(name==='plan'&&!arg)return {kind:'setting',key:'mode',value:'plan'};
  const panels:Record<string,AgyPanel>={help:'commands',commands:'commands',accounts:'accounts',account:'accounts',settings:'launch',mode:'launch',plan:'launch',agent:'agents',agents:'agents',mcp:'mcp',plugin:'plugins',plugins:'plugins',skills:'skills',rules:'rules',memory:'rules',hooks:'hooks',permissions:'permissions',config:'config',tasks:'tasks',context:'context',diff:'files',files:'files',usage:'usage',quota:'usage',credits:'usage',model:'launch',effort:'launch',capabilities:'capabilities'};
  if(panels[name]&&!arg)return {kind:'panel',panel:panels[name],...(['usage','quota','credits'].includes(name)?{query:name as AgyReadQuery}:{})};
  return {kind:'unsupported',message:'此原生命令尚无已验证的远程控制接口，未发送给模型。请在“功能”中选择对应操作；技能可通过明确的文件引用使用。'};
}
