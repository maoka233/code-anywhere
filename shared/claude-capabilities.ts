/** Integration inventory, not a claim that CLI and SDK expose identical UIs. */
export const claudeCapabilities=[
 {name:'原生推理设置',status:'已接入',detail:'low、medium、high、xhigh、max、ultracode；命令与下拉框共用控制和持久设置。ultracode 同时启用原生工作流，受本机原生能力限制。'},
 {name:'原生权限模式',status:'已接入',detail:'default、acceptEdits、plan、auto、dontAsk、bypassPermissions；跳过确认需显式选择，仅用于本会话。auto 可用性由原生控制回执决定。'},
 {name:'权限规则编辑',status:'部分接入',detail:'原生 allow / ask / deny 规则继续生效；目前可以选择权限模式，但不冒充已经具备原生完整规则编辑器。'},
 {name:'/model 参数与设置恢复',status:'已接入',detail:'模型命令同步会话配置；不把设置命令作为模型任务执行。重启保留选定推理和权限模式。'},
 {name:'会话列表、归档、删除',status:'已接入',detail:'同一套界面操作；原生历史删除使用官方 SDK。'},
 {name:'流式回复、工具确认、向用户提问',status:'已接入',detail:'原生结构化事件和审批回调。'},
 {name:'/rewind：回退对话',status:'已接入',detail:'官方历史读取和 forkSession；旧记录保留为当前会话的版本，不会自动发送。'},
 {name:'/rewind：恢复文件',status:'已接入',detail:'原生 rewindFiles 预览和执行；需要原本存在的文件快照。'},
 {name:'编辑历史消息、切换对话版本',status:'已接入',detail:'回退后将原文放回输入框；切换版本不恢复文件，也不重新运行工具。'},
 {name:'只重新组织回答、不重做任务',status:'尚未接入',detail:'不等同于 /rewind；必须另行限制工具与副作用，不能用回退后重发冒充。'},
 {name:'/compact 与指定区间摘要',status:'部分接入',detail:'当前原生会话公布的 /compact 可以使用；rewind 菜单中的前后区间摘要尚未图形化。'},
 {name:'MCP',status:'部分接入',detail:'连接状态和工具可用；单个服务重连、启停、配置编辑还没有图形入口。'},
 {name:'子代理和后台任务',status:'部分接入',detail:'已有执行记录、后台状态和停止入口；原生代理配置管理未完整图形化。'},
 {name:'Skills、插件、Hooks、项目记忆',status:'部分接入',detail:'随原生配置加载，动态命令可用；安装、重载和编辑管理尚未全部覆盖。'},
 {name:'原生交互式专用对话框',status:'尚未完整接入',detail:'仅暴露已适配的功能；不支持的原生对话框明确取消，不伪装为执行成功。'},
 {name:'消息时间',status:'已接入',detail:'新回复记录结束事件时间；历史数据依据保存的事件回填，无依据的不编造完成时间。'}
] as const;
