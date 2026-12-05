export interface PhaseBridgeRule {file:string;sha256:string;old:string;replacement:string}
export const phaseBridgeRules:readonly PhaseBridgeRule[];
export function transformPhaseSource(source:string,file:string):string;
export function verifyPiUiPhaseBridge(cli:string):{version:string;modules:{url:string;file:string;source:string;transformed:string}[]};
export function installPiUiPhaseBridge(cli:string):{deregister():void};
