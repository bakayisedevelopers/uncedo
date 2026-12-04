'use strict';

const AI_UNAVAILABLE_REPLY = 'Sorry, I could not process that message right now. Please try again shortly, or contact Uncedo through the app.';

function canSendAiUnavailableReply({
  phase,
  toolExecutionStarted = false,
  onlyReadOnlyToolsExecuted = false,
  outboundAttempted = false,
} = {}) {
  if (outboundAttempted === true) return false;
  if (phase === 'classification') {
    return toolExecutionStarted !== true || onlyReadOnlyToolsExecuted === true;
  }
  if (phase === 'tool_execution') {
    return onlyReadOnlyToolsExecuted === true;
  }
  return false;
}

async function attemptAiUnavailableReply({
  phase,
  toolExecutionStarted = false,
  onlyReadOnlyToolsExecuted = false,
  outboundAttempted = false,
  sendReply,
} = {}) {
  if (!canSendAiUnavailableReply({ phase, toolExecutionStarted, onlyReadOnlyToolsExecuted, outboundAttempted }) || typeof sendReply !== 'function') {
    return { attempted: false, sent: false };
  }
  const result = await sendReply(AI_UNAVAILABLE_REPLY, null, 'assistant_failure_fallback');
  return { attempted: true, sent: result?.sent === true };
}

module.exports = { AI_UNAVAILABLE_REPLY, attemptAiUnavailableReply, canSendAiUnavailableReply };
