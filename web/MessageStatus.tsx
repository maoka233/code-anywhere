import { AlertCircle, Square } from 'lucide-react';
import type { NativeMessage, Run } from '../shared/types.js';

/** A native abort is a stopped generation, not a provider failure. Preserve raw details. */
export function MessageStatus({ message, runs = [] }: { message: NativeMessage; runs?: readonly Run[] }) {
  // Some compatible providers encode an explicit abort as stopReason=error.
  // Only a known abort receipt AND a matching cancelled run may override that shape.
  const cancelledByRun = message.errorMessage === 'This operation was aborted'
    && typeof message.timestamp === 'number'
    && runs.some(run => run.state === 'cancelled' && run.started_at !== null && run.ended_at !== null
      && message.timestamp! >= run.started_at && message.timestamp! <= run.ended_at);
  if (message.stopReason === 'aborted' || cancelledByRun) return <div className="message-stopped">
    <div className="row" role="status"><Square size={13}/><span>本次生成已停止</span></div>
    {message.errorMessage && <details><summary>查看停止详情</summary><pre>{message.errorMessage}</pre></details>}
  </div>;
  if (!message.errorMessage) return null;
  return <div className="inline-error"><AlertCircle size={15}/>{message.errorMessage}</div>;
}
