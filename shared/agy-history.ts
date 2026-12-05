import type {AgyAttachment} from './agy-attachments.js';
export interface AgyHistoryPoint {id:string;messageId?:string;attachments?:AgyAttachment[];text:string;index:number;at?:number;canRewind:boolean;reason?:string;}
export interface AgyHistoryVersion {id:string;title:string;createdAt:number;current:boolean;messageCount:number;}
export interface AgyHistoryView {points:AgyHistoryPoint[];versions:AgyHistoryVersion[];canChange:boolean;reason?:string;}
export interface AgyRewindPreview {point:AgyHistoryPoint;revision:string;canRewind:boolean;reason?:string;messagesAfter:number;nativeStepsAfter:number;projectFilesPreserved:true;oldBranchPreserved:true;}
export interface AgyRewindReceipt {id:string;operationId:string;versionId:string;draft?:string;attachments?:AgyAttachment[];taskSubmitted:false;projectFilesPreserved:true;oldBranchPreserved:true;replayed?:boolean;}

/** Native undo is in-place and never promises to undo arbitrary shell/network effects. */
export type AgyNativeUndoMode='conversation'|'conversation-files';
export interface AgyNativeUndoFile {path:string;action:'modify'|'create'|'delete';diff:string;bytes:number;}
export interface AgyUndoBackup {id:string;createdAt:number;title:string;nativeId:string;messageCount:number;hasFiles:boolean;}
export interface AgyNativeUndoPending {operationId:string;kind:'native-rewind'|'native-restore';state:string;}
export interface AgyNativeUndoView extends AgyHistoryView {backups:AgyUndoBackup[];pending?:AgyNativeUndoPending;}
export interface AgyNativeUndoPreview {contract:'native-direct-v1';revision:string;canRewind:boolean;reason?:string;mode:AgyNativeUndoMode;point?:AgyHistoryPoint;backup?:AgyUndoBackup;files:AgyNativeUndoFile[];messagesAfter:number;nativeStepsAfter:number;sameNativeId:boolean;projectFilesPreserved:boolean;backupCreatedBeforeMutation:true;}
export interface AgyNativeUndoReceipt {id:string;operationId:string;backupId:string;draft?:string;attachments?:AgyAttachment[];taskSubmitted:false;nativeId:string;sameNativeId:boolean;projectFilesPreserved:boolean;backupCreated:true;replayed?:boolean;}
