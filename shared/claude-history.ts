export type ClaudeRewindMode='conversation'|'files'|'both';
export interface ClaudeHistoryPoint {id:string;messageId?:string;text:string;at?:number;}
export interface ClaudeHistoryVersion {id:string;title:string;createdAt:number;current:boolean;}
export interface ClaudeFileRewind {canRewind:boolean;error?:string;filesChanged?:string[];insertions?:number;deletions?:number;skippedLinks?:number;}
export interface ClaudeRewindPreview {point:ClaudeHistoryPoint;mode:ClaudeRewindMode;revision:string;canRewind:boolean;reason?:string;files?:ClaudeFileRewind;messagesAfter:number;}
export interface ClaudeRewindReceipt {id:string;operationId:string;mode:ClaudeRewindMode;versionId?:string;draft?:string;files?:ClaudeFileRewind;replayed?:boolean;taskSubmitted:false;}
