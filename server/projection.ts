import { nativeEntries, historyMessages } from './native-history.js';
import type { NativeMessage } from '../shared/types.js';
import { safeMessage } from '../shared/projection.js';
export { safeMessage, textOf, emptyProjection, applyEvent, compactWireEvent } from '../shared/projection.js';
/** Read-only transcript view. Pi's JSONL remains the authority; UI data never becomes model context. */
export function readTranscript(path:string):NativeMessage[]{
  return historyMessages(nativeEntries(path));
}
