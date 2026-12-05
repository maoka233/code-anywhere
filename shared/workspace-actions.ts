import type {Workspace} from './types.js';
export type WorkspaceAction='rename'|'delete';
export interface WorkspaceSelection {kind:WorkspaceAction;workspace:Pick<Workspace,'id'|'name'|'path'>}
export interface WorkspaceDeletePreview {
 id:string;name:string;path:string;revision:string;
 pi:{total:number;archived:number};claude:{total:number;archived:number};agy?:{total:number;archived:number};legacy:number;
 totalSessions:number;runCount:number;attachmentCount:number;
 canDelete:boolean;reason?:string;cleanupFiles:number;cleanupBytes:number;preservedFiles:number;
 projectFilesPreserved:true;
}
export interface WorkspaceDeleteReceipt {
 id:string;deleted:true;duplicate:boolean;piSessionIds:string[];claudeSessionIds:string[];agySessionIds?:string[];projectFilesPreserved:true;
 cleanup:{complete:boolean;pendingFiles:number;removedFiles:number;removedBytes:number;preservedFiles:number;missingFiles:number};
}
