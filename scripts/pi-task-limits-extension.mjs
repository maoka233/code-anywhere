/** Preserve Pi's original shell execution, output and process-tree cancellation.
 * Only fill an omitted timeout; explicit native deadlines always win. */
export const DEFAULT_COMMAND_TIMEOUT_SECONDS = 600;
export default function taskLimits(pi) {
  const configured = Number(process.env.PI_ANYWHERE_COMMAND_TIMEOUT_SECONDS);
  const seconds = Number.isFinite(configured) && configured >= 1 && configured <= 86400
    ? configured : DEFAULT_COMMAND_TIMEOUT_SECONDS;
  pi.on('before_agent_start', event => ({systemPrompt: event.systemPrompt +
    `\nPi Anywhere foreground shell commands have a ${seconds}-second default timeout. For a known long build/test, supply an explicit finite timeout. Prefer targeted searches over traversing an entire home/Library directory. After a timeout inspect the partial result; do not blindly repeat a potentially mutating command. A tool timeout is not successful task completion.`}));
  pi.on('tool_call', (event, ctx) => {
    if (!['bash', 'powershell'].includes(event.toolName)) return;
    if (event.input.timeout === undefined) event.input.timeout = seconds;
    const timeout = event.input.timeout;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout * 1000 > 2147483647) return;
    // Structured metadata only; no command, user text, output, or credentials.
    ctx.ui.setStatus('pa_tool_deadline', JSON.stringify({type:'pa_tool_deadline',
      toolCallId:event.toolCallId, toolName:event.toolName, timeoutSeconds:timeout}));
  });
}
