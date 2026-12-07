'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HANDOFF_REMINDER_COOLDOWN_MS,
  RESUME_AI_BUTTON_ID,
  RESUME_AI_BUTTON_TITLE,
  buildHandoffReminderInteractive,
  isExplicitResumeAiRequest,
  shouldAutoReleaseStaleHandoff,
  shouldSendHandoffReminder,
} = require('./humanHandoffGuard');

test('shouldAutoReleaseStaleHandoff releases missing, non-existent, or closed tickets', () => {
  assert.equal(shouldAutoReleaseStaleHandoff({ activeSupportTicketId: '', ticketExists: false }), true);
  assert.equal(shouldAutoReleaseStaleHandoff({ activeSupportTicketId: 'wa_support_1', ticketExists: false }), true);
  assert.equal(shouldAutoReleaseStaleHandoff({ activeSupportTicketId: 'wa_support_1', ticketExists: true, ticketStatus: 'resolved' }), true);
  assert.equal(shouldAutoReleaseStaleHandoff({ activeSupportTicketId: 'wa_support_1', ticketExists: true, ticketStatus: 'closed' }), true);
  assert.equal(shouldAutoReleaseStaleHandoff({ activeSupportTicketId: 'wa_support_1', ticketExists: true, ticketStatus: 'in_progress' }), false);
  assert.equal(shouldAutoReleaseStaleHandoff({ activeSupportTicketId: 'wa_support_1', ticketExists: true, ticketStatus: 'waiting_on_customer' }), false);
});

test('isExplicitResumeAiRequest recognizes button tap and explicit text commands only', () => {
  assert.equal(isExplicitResumeAiRequest({ buttonId: RESUME_AI_BUTTON_ID, inboundType: 'interactive' }), true);
  assert.equal(isExplicitResumeAiRequest({ text: 'Resume AI', inboundType: 'text' }), true);
  assert.equal(isExplicitResumeAiRequest({ text: 'return to ai assistant', inboundType: 'text' }), true);
  assert.equal(isExplicitResumeAiRequest({ text: 'exit support', inboundType: 'text' }), true);
  assert.equal(isExplicitResumeAiRequest({ text: 'Hi', inboundType: 'text' }), false);
  assert.equal(isExplicitResumeAiRequest({ text: 'Yes, they apologized', inboundType: 'text' }), false);
});

test('shouldSendHandoffReminder stays silent during active support chat and prompts after stale gap or website ref', () => {
  const nowMs = 1_800_000_000_000;
  // Active conversation 5 minutes ago -> silent
  const activeRes = shouldSendHandoffReminder({
    text: 'Yes that happened yesterday',
    previousTicketActivityAtMs: nowMs - 5 * 60 * 1000,
    lastHandoffReminderAtMs: 0,
    nowMs,
  });
  assert.equal(activeRes.send, false);
  assert.equal(activeRes.reason, 'active_handoff_silent');

  // Stale conversation 19 hours later -> sends reminder
  const staleRes = shouldSendHandoffReminder({
    text: 'Hi',
    previousTicketActivityAtMs: nowMs - 19 * 60 * 60 * 1000,
    lastHandoffReminderAtMs: 0,
    nowMs,
  });
  assert.equal(staleRes.send, true);
  assert.equal(staleRes.reason, 'stale_handoff_gap');

  // Follow-up message 10 seconds after reminder -> silent again
  const cooledRes = shouldSendHandoffReminder({
    text: 'Hello?',
    previousTicketActivityAtMs: nowMs - 19 * 60 * 60 * 1000,
    lastHandoffReminderAtMs: nowMs - 10 * 1000,
    nowMs,
  });
  assert.equal(cooledRes.send, false);

  // Website booking ref after cooldown -> sends reminder with website booking context
  const webRes = shouldSendHandoffReminder({
    text: 'Hi Uncedo, I found this service on your website and would like to book it (Ref: wfq_dfbe793c_4a5f30ab5c)',
    previousTicketActivityAtMs: nowMs - 10 * 60 * 1000,
    lastHandoffReminderAtMs: nowMs - HANDOFF_REMINDER_COOLDOWN_MS,
    nowMs,
  });
  assert.equal(webRes.send, true);
  assert.equal(webRes.hasWebRef, true);
  assert.equal(webRes.reason, 'website_booking_ref');
});

test('buildHandoffReminderInteractive uses Meta-compliant button title length', () => {
  assert.ok(RESUME_AI_BUTTON_TITLE.length <= 20);
  const prompt = buildHandoffReminderInteractive({ caseReference: 'CASE-E4BBF4', hasWebRef: true });
  assert.equal(prompt.interactive.type, 'button');
  assert.equal(prompt.interactive.action.buttons[0].reply.id, RESUME_AI_BUTTON_ID);
  assert.equal(prompt.interactive.action.buttons[0].reply.title, RESUME_AI_BUTTON_TITLE);
  assert.match(prompt.text, /CASE-E4BBF4/);
});
