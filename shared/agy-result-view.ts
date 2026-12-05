import type {AgyRun} from './agy.js';
export function agyRunErrorTitle(run:Pick<AgyRun,'state'|'error'>):string {
 if(run.state==='cancelled')return '已停止';
 if(run.state==='interrupted')return '本轮结束状态未确认';
 if(run.error==='目标账号已有不同的原生历史，未覆盖或切换')return '账号切换未完成';
 return '本轮执行异常';
}
export function agyResultEvidenceLabel(decision?:string):string {
 if(decision==='recovered-error-isolated')return '本轮中途异常已恢复，原生已确认正常结束';
 if(decision==='historical-error-isolated')return '已核实本轮正常完成，原生汇总中的旧错误已隔离';
 if(decision==='current-error')return '原生记录了本轮异常，详情见执行记录';
 if(decision==='native-success')return '原生返回本轮完成';
 return '完成状态尚未充分确认';
}
