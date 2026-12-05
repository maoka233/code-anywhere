export interface DeletePreview {
  id:string;
  title:string;
  archived:boolean;
  revision:string;
  runCount:number;
  attachmentCount:number;
  branchCount:number;
  canDelete:boolean;
  reason?:string;
  storagePolicy:'remove-exclusive-managed-files';
  cleanupFiles:number;
  cleanupBytes:number;
  sharedFiles:number;
  outsideManagedFiles:number;
}
export interface DeleteReceipt {
  id:string;
  deleted:true;
  duplicate:boolean;
  retainedNativeFiles:boolean;
  cleanup?:{complete:boolean;pendingFiles:number;removedFiles:number;removedBytes:number;preservedFiles:number;missingFiles:number};
  preservedBranches:number;
}
export type SessionAction='rename'|'archive'|'restore'|'delete';
