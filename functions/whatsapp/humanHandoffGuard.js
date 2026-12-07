'use strict';

const RESUME_AI_BUTTON_ID = 'wa_resume_ai_assistant';
const RESUME_AI_BUTTON_TITLE = 'Resume AI assistant';
const HANDOFF_REMINDER_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const WEBSITE_REF_COOLDOWN_MS = 60 * 1000;
const PENDING_WEBSITE_BOOKING_TTL_MS = 30 * 60 * 1000;

const EXPLICIT_RESUME_AI_RE = /^(?:resume\s+ai(?:\s+assistant)?|return\s+to\s+ai(?:\s+assistant)?|back\s+to\s+(?:ai|assistant|bot)|exit\s+support|stop\s+support|end\s+support|use\s+(?:the\s+)?(?:ai|assistant))$/i;
const WEBSITE_BOOKING_REF_RE = /\b(?:UNC-[A-Z0-9]{4,12}|wfq_[a-z0-9]{6,24}_[a-z0-9]{6,24})\b/i;

function isTicketClosedStatus(status = '') {
  return ['resolved', 'closed'].includes(String(status || '').trim().toLowerCase());
}

function isExplicitResumeAiRequest({ buttonId = '', inboundType = 'text', text = '' } = {}) {
  if (String(buttonId || '').trim() === RESUME_AI_BUTTON_ID) return true;
  if (String(inboundType || 'text').trim().toLowerCase() !== 'text') return false;
  return EXPLICIT_RESUME_AI_RE.test(String(text || '').trim());
}

function containsWebsiteBookingReference(text = '') {
  return WEBSITE_BOOKING_REF_RE.test(String(text || ''));
}

function shouldAutoReleaseStaleHandoff({
  activeSupportTicketId = '',
  ticketExists = false,
  ticketStatus = '',
} = {}) {
  if (!String(activeSupportTicketId || '').trim()) return true;
  if (!ticketExists) return true;
  return isTicketClosedStatus(ticketStatus);
}

function shouldSendHandoffReminder({
  text = '',
  inboundType = 'text',
  previousTicketActivityAtMs = 0,
  lastHandoffReminderAtMs = 0,
  nowMs = Date.now(),
} = {}) {
  const hasWebRef = String(inboundType || 'text').trim().toLowerCase() === 'text'
    && containsWebsiteBookingReference(text);
  const lastReminder = Number(lastHandoffReminderAtMs || 0);
  const msSinceReminder = lastReminder > 0 ? Math.max(0, nowMs - lastReminder) : Number.POSITIVE_INFINITY;

  if (hasWebRef) {
    return {
      send: msSinceReminder >= WEBSITE_REF_COOLDOWN_MS,
      reason: 'website_booking_ref',
      hasWebRef: true,
    };
  }

  const lastActivity = Number(previousTicketActivityAtMs || 0);
  const msSinceActivity = lastActivity > 0 ? Math.max(0, nowMs - lastActivity) : Number.POSITIVE_INFINITY;
  const isStaleGap = msSinceActivity >= HANDOFF_REMINDER_COOLDOWN_MS;
  return {
    send: isStaleGap && msSinceReminder >= HANDOFF_REMINDER_COOLDOWN_MS,
    reason: isStaleGap ? 'stale_handoff_gap' : 'active_handoff_silent',
    hasWebRef: false,
  };
}

function buildHandoffReminderInteractive({ caseReference = '', hasWebRef = false } = {}) {
  const cleanRef = String(caseReference || '').trim();
  const refSuffix = cleanRef ? ` (${cleanRef})` : '';
  const text = hasWebRef
    ? `Your WhatsApp chat is still connected to Uncedo Support${refSuffix}, so your message was added to that support thread. Tap *${RESUME_AI_BUTTON_TITLE}* below to switch back to the assistant and continue this website booking.`
    : `Your WhatsApp chat is still connected to Uncedo Support${refSuffix}, so your message was added to your open support thread. Reply here to keep messaging Support, or tap *${RESUME_AI_BUTTON_TITLE}* below to return to the automated assistant.`;

  return {
    text,
    interactive: {
      type: 'button',
      body: {
        text: text.slice(0, 1024),
      },
      action: {
        buttons: [
          {
            type: 'reply',
            reply: {
              id: RESUME_AI_BUTTON_ID,
              title: RESUME_AI_BUTTON_TITLE,
            },
          },
        ],
      },
    },
  };
}

module.exports = {
  HANDOFF_REMINDER_COOLDOWN_MS,
  PENDING_WEBSITE_BOOKING_TTL_MS,
  RESUME_AI_BUTTON_ID,
  RESUME_AI_BUTTON_TITLE,
  WEBSITE_REF_COOLDOWN_MS,
  buildHandoffReminderInteractive,
  containsWebsiteBookingReference,
  isExplicitResumeAiRequest,
  isTicketClosedStatus,
  shouldAutoReleaseStaleHandoff,
  shouldSendHandoffReminder,
};
