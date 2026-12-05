/** Clear only the selected conversation's local drafts and uncertain requests. */
export function clearSessionLocalState(storage:Pick<Storage,'getItem'|'removeItem'>,id:string){
  for(const prefix of ['pa.draft.','pa.attachments.','pa.outbox.','pa.revision.','pa.version.'])storage.removeItem(prefix+id);
  if(storage.getItem('pa.active')===id)storage.removeItem('pa.active');
}
