import type {AgyEffort} from './agy.js';
export const agyExplicitEfforts=['low','medium','high','xhigh','max'] as const;
export interface AgyModelControl {model:string;state:'ready'|'default';adjustable:boolean;available:Exclude<AgyEffort,'auto'>[];current?:string;observedAt:number;}
export function defaultAgyModelControl():AgyModelControl{return {model:'',state:'default',adjustable:false,available:[],observedAt:0};}
/** Effort is an optional MODEL capability, not a CLI-wide menu. Never infer it
 * from names such as Thinking/High or a global --help flag. */
export function parseAgyModelControl(output:string,model:string,now=Date.now()):AgyModelControl{
 let j:any;try{j=JSON.parse(output);}catch{throw Error('无法读取原生模型强度能力；没有推测可选档位');}
 if(j.num_turns!==0||Object.values(j.usage||{}).some(v=>typeof v==='number'&&v!==0))throw Error('模型能力查询不是零生成查询，已停止');
 if(j.status!=='SUCCESS'||j.command?.name!=='effort')throw Error('原生模型强度查询未成功；没有把失败当作不支持');
 const d=j.command.data;if(!d||typeof d.adjustable!=='boolean')throw Error('原生模型强度结构未识别');
 if(!d.adjustable)return {model,state:'ready',adjustable:false,available:[],observedAt:now};
 if(!Array.isArray(d.available)||!d.available.length||d.available.some((v:any)=>!agyExplicitEfforts.includes(v))||typeof d.current!=='string'||!d.available.includes(d.current))throw Error('原生模型强度选项未通过校验');
 return {model,state:'ready',adjustable:true,available:[...new Set(d.available)] as AgyModelControl['available'],current:d.current,observedAt:now};
}
export function agyEffectiveEffort(model:string,requested:AgyEffort,control?:AgyModelControl):{argument?:Exclude<AgyEffort,'auto'>;effective:string;adjusted:boolean}{
 if(!model||!control||control.state!=='ready'||control.model!==model)return {effective:'auto',adjusted:requested!=='auto'};
 if(!control.adjustable)return {effective:'model',adjusted:requested!=='auto'};
 if(requested!=='auto'&&control.available.includes(requested)&&requested===control.current)return {argument:requested,effective:requested,adjusted:false};
 return {effective:control.current||'auto',adjusted:requested!=='auto'};
}
