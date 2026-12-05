/** Presentation only. Derive a bounded label from actual tool metadata; never
 * infer success, execute a command, or change the model's original history. */
export function safeToolLabel(value:unknown,max=150):string {
 return (typeof value==='string'?value:'').replace(/\bsk-[\w-]{12,}/g,'[已隐藏密钥]').replace(/(Bearer\s+)[\w.\-]+/gi,'$1[已隐藏]').replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)[^\s,;]+/gi,'$1[已隐藏]').replace(/[\r\n\t]+/g,' ').trim().slice(0,max);
}
export function toolArguments(input:unknown,inputText?:string):Record<string,any>{
 if(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length)return input as Record<string,any>;
 try{const p=JSON.parse(typeof input==='string'?input:inputText||'{}');return p&&typeof p==='object'&&!Array.isArray(p)?p:{};}catch{return {};}
}
export function toolSummary(name:string,input:unknown,inputText?:string):string {
 const a=toolArguments(input,inputText),n=name.toLowerCase().split('__').at(-1)||'工具';
 const file=safeToolLabel(a.file_path||a.path||a.Path||a.filename||a.AbsolutePath||a.TargetFile||a.SearchPath||a.SearchDirectory||a.DirectoryPath),path=file.replace(/\\/g,'/').split('/').filter(Boolean).slice(-2).join('/');
 const description=safeToolLabel(a.description||a.summary||a.title||a.subject||a.Description||a.toolSummary||a.Role);
 let label='';
 if(n==='read'||n==='read_file'||n==='view_file')label='读取'+(path?' '+path:'文件');
 else if(['write','write_file','write_to_file'].includes(n))label='写入'+(path?' '+path:'文件');
 else if(['edit','edit_file','multiedit','apply_patch','replace_file_content','multi_replace_file_content'].includes(n))label='修改'+(path?' '+path:'文件');
 else if(['bash','exec','shell','execute_command','run_command'].includes(n))label='执行命令'+(description?' · '+description:(a.command||a.CommandLine)?' · '+safeToolLabel(a.command||a.CommandLine,110):'');
 else if(['grep','search','glob','find','grep_search','find_by_name','list_dir'].includes(n))label='搜索'+(safeToolLabel(a.pattern||a.query||a.Pattern||a.Query)?' '+safeToolLabel(a.pattern||a.query||a.Pattern||a.Query,70):'文件')+(path?' · '+path:'');
 else if(n==='agent'||n==='task'||n==='invoke_subagent')label='子任务'+(description?' · '+description:'');
 else if(n==='taskget')label='查看任务'+(a.taskId?' #'+safeToolLabel(String(a.taskId),30):'');
 else if(n==='taskupdate')label='更新任务'+(a.taskId?' #'+safeToolLabel(String(a.taskId),30):'')+(a.status?' · '+safeToolLabel(a.status,30):'');
 else if(n==='tasklist')label='查看任务列表';
 else if(n==='taskcreate')label='创建任务'+(description?' · '+description:'');
 else if(n==='todowrite'||n==='update_steps')label='更新待办'+(Array.isArray(a.todos||a.steps)?' · '+(a.todos||a.steps).length+' 项':'');
 else if(n==='enterplanmode')label='进入规划模式';
 else if(n==='exitplanmode')label='提交执行计划';
 else if(n==='askuserquestion'||n==='ask_question')label='等待你的选择';
 else if(n==='webfetch'||n==='websearch'||n==='search_web'||n==='read_url_content')label='查询网页'+(safeToolLabel(a.query||a.url)?' · '+safeToolLabel(a.query||a.url,110):'');
 else label=safeToolLabel(name||'工具',60)+(description?' · '+description:path?' · '+path:'');
 return safeToolLabel(label);
}
