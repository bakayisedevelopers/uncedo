import { normalizeWhatsAppPhone } from './adminDirectory.js';

export function resolveTimestampMs(value) {
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value?.toMillis === 'function') {
    const ms = value.toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  const seconds = Number(value?.seconds ?? value?._seconds);
  if (Number.isFinite(seconds)) {
    const nanos = Number(value?.nanoseconds ?? value?._nanoseconds ?? 0);
    return (seconds * 1000) + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1e6);
  }
  const parsed = Date.parse(String(value).trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizeWhatsAppMessageRecord(raw = {}, fallbackId = '') {
  const id = String(raw.id || raw.eventId || fallbackId || '').trim();
  const rawDirection = String(raw.direction || '').trim().toLowerCase();
  const rawSenderType = String(raw.senderType || '').trim().toLowerCase();
  const rawType = String(raw.type || raw.interactiveType || 'text').trim().toLowerCase();
  const rawPurpose = String(raw.purpose || '').trim().toLowerCase();
  const templateName = String(raw.templateName || '').trim();
  const interactiveType = String(raw.interactiveType || '').trim().toLowerCase();

  let direction = 'outbound';
  if (rawDirection === 'inbound' || rawSenderType === 'user' || rawSenderType === 'customer' || rawSenderType === 'helper') {
    direction = 'inbound';
  } else if (rawDirection === 'outbound' || rawDirection === 'relay') {
    direction = 'outbound';
  } else if (rawSenderType === 'assistant' || rawSenderType === 'admin' || rawSenderType === 'system') {
    direction = 'outbound';
  }

  let senderCategory = 'system';
  if (direction === 'inbound') {
    senderCategory = 'user';
  } else if (rawSenderType === 'admin' || rawType === 'human_support_reply') {
    senderCategory = 'support';
  } else if (rawDirection === 'relay') {
    senderCategory = 'relay';
  } else if (templateName && !String(raw.text || '').trim()) {
    senderCategory = 'template';
  }

  const rawText = String(
    raw.text
    || raw.body
    || raw.media?.caption
    || raw.interactive?.body?.text
    || '',
  ).trim();

  let displayText = rawText;
  if (!displayText) {
    if (templateName) {
      displayText = `Sent WhatsApp template: ${templateName}`;
    } else if (raw.media?.filename) {
      displayText = `[${raw.media.mediaType || rawType || 'attachment'}: ${raw.media.filename}]`;
    } else if (rawType && rawType !== 'text') {
      displayText = `[${rawType.replace(/_/g, ' ')} message]`;
    } else {
      displayText = '[Empty message]';
    }
  }

  const createdAtMs = resolveTimestampMs(
    raw.createdAtMs
    || raw.timestampMs
    || raw.createdAt
    || raw.sentAt
    || raw.receivedAtMs
    || raw.updatedAt,
  );

  const deliveryStatus = String(raw.deliveryStatus || raw.status || '').trim().toLowerCase();
  const errorMessage = String(
    raw.errorMessage
    || raw.metaMessage
    || raw.metaDetails
    || raw.failureReason
    || '',
  ).trim();

  return {
    id: id || `msg_${createdAtMs}_${direction}`,
    eventId: String(raw.eventId || id || '').trim(),
    sourceEventId: String(raw.sourceEventId || '').trim(),
    identityId: String(raw.identityId || '').trim(),
    direction,
    rawDirection: rawDirection || direction,
    senderCategory,
    senderType: rawSenderType || (direction === 'inbound' ? 'user' : 'system'),
    type: rawType || 'text',
    interactiveType,
    templateName,
    purpose: rawPurpose,
    text: displayText,
    rawText,
    status: deliveryStatus,
    failureStage: String(raw.failureStage || '').trim(),
    errorMessage,
    requestId: String(raw.requestId || '').trim(),
    ticketId: String(raw.ticketId || '').trim(),
    profileName: String(raw.profileName || '').trim(),
    createdAtMs,
    media: raw.media ? {
      assetId: String(raw.media.assetId || '').trim(),
      mimeType: String(raw.media.mimeType || '').trim(),
      mediaType: String(raw.media.mediaType || '').trim(),
      filename: String(raw.media.filename || '').trim(),
      caption: String(raw.media.caption || '').trim(),
    } : null,
    fromMemory: Boolean(raw.fromMemory),
  };
}

export function buildMemoryTurnsAsMessages(conversation = null) {
  if (!conversation || typeof conversation !== 'object') return [];
  const identityId = String(conversation.identityId || conversation.id || '').trim();
  const olderTurns = Array.isArray(conversation.conversationSummary?.olderTurns)
    ? conversation.conversationSummary.olderTurns
    : [];
  const recentHistory = Array.isArray(conversation.recentHistory)
    ? conversation.recentHistory
    : [];

  return [...olderTurns, ...recentHistory]
    .map((turn, index) => {
      if (!turn || !String(turn.text || '').trim()) return null;
      const isAssistant = String(turn.role || '').trim().toLowerCase() === 'assistant';
      const timestampMs = resolveTimestampMs(turn.timestampMs || turn.receivedAtMs);
      return normalizeWhatsAppMessageRecord({
        id: String(turn.eventId || `memory_${isAssistant ? 'out' : 'in'}_${timestampMs}_${index}`),
        eventId: String(turn.eventId || ''),
        identityId,
        direction: isAssistant ? 'outbound' : 'inbound',
        senderType: isAssistant ? 'assistant' : 'user',
        type: turn.type || 'text',
        text: turn.text,
        status: isAssistant ? 'sent' : 'received',
        createdAtMs: timestampMs,
        fromMemory: true,
      });
    })
    .filter(Boolean);
}

export function mergeWhatsAppTranscript({
  messageDocs = [],
  extraMessages = [],
  conversation = null,
} = {}) {
  const byId = new Map();
  const knownEventIds = new Set();

  const registerRealMessage = (raw, index) => {
    const normalized = normalizeWhatsAppMessageRecord(raw, `doc_${index}`);
    const existing = byId.get(normalized.id);
    if (!existing || existing.fromMemory || (normalized.text.length >= existing.text.length && !normalized.fromMemory)) {
      byId.set(normalized.id, normalized);
    }
    if (normalized.eventId) knownEventIds.add(normalized.eventId);
    if (normalized.id) knownEventIds.add(normalized.id);
  };

  (Array.isArray(extraMessages) ? extraMessages : []).forEach((item, index) => registerRealMessage(item, `extra_${index}`));
  (Array.isArray(messageDocs) ? messageDocs : []).forEach((item, index) => registerRealMessage(item, `live_${index}`));

  const realMessages = [...byId.values()];
  const memoryMessages = buildMemoryTurnsAsMessages(conversation);

  memoryMessages.forEach((memMsg) => {
    if (memMsg.eventId && knownEventIds.has(memMsg.eventId)) return;
    if (byId.has(memMsg.id)) return;

    const memPrefix = memMsg.text.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
    const isDuplicateOfReal = realMessages.some((real) => {
      if (real.direction !== memMsg.direction) return false;
      const realPrefix = real.text.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
      if (!memPrefix || !realPrefix) return false;
      const timeClose = Math.abs((real.createdAtMs || 0) - (memMsg.createdAtMs || 0)) <= 120000;
      return timeClose && (realPrefix.startsWith(memPrefix) || memPrefix.startsWith(realPrefix));
    });

    if (!isDuplicateOfReal) {
      byId.set(memMsg.id, memMsg);
    }
  });

  return [...byId.values()].sort((left, right) => {
    const timeDiff = (left.createdAtMs || 0) - (right.createdAtMs || 0);
    if (timeDiff !== 0) return timeDiff;
    if (left.direction !== right.direction) {
      return left.direction === 'inbound' ? -1 : 1;
    }
    return String(left.id || '').localeCompare(String(right.id || ''));
  });
}

export function buildWhatsAppThreadSummaries({
  customers = [],
  helpers = [],
  whatsappIdentities = [],
  whatsappConversations = [],
  recentMessages = [],
} = {}) {
  const customerByIdentityId = new Map();
  const customerByUid = new Map();
  (Array.isArray(customers) ? customers : []).forEach((customer) => {
    const identityId = String(customer?.identityId || '').trim();
    const uid = String(customer?.uid || customer?.id || '').trim();
    if (identityId) customerByIdentityId.set(identityId, customer);
    if (uid) customerByUid.set(uid, customer);
  });

  const helperByIdentityId = new Map();
  const helperByUid = new Map();
  (Array.isArray(helpers) ? helpers : []).forEach((helper) => {
    const identityId = String(helper?.identityId || '').trim();
    const uid = String(helper?.uid || helper?.id || '').trim();
    if (identityId) helperByIdentityId.set(identityId, helper);
    if (uid) helperByUid.set(uid, helper);
  });

  const identityById = new Map();
  (Array.isArray(whatsappIdentities) ? whatsappIdentities : []).forEach((raw) => {
    const id = String(raw?.id || raw?.identityId || '').trim();
    if (id) identityById.set(id, { ...raw, id });
  });

  const conversationByIdentityId = new Map();
  (Array.isArray(whatsappConversations) ? whatsappConversations : []).forEach((raw) => {
    const id = String(raw?.identityId || raw?.id || '').trim();
    if (id) conversationByIdentityId.set(id, { ...raw, id });
  });

  const latestMessageByIdentityId = new Map();
  (Array.isArray(recentMessages) ? recentMessages : []).forEach((raw) => {
    const normalized = normalizeWhatsAppMessageRecord(raw);
    if (!normalized.identityId) return;
    const prev = latestMessageByIdentityId.get(normalized.identityId);
    if (!prev || normalized.createdAtMs >= prev.createdAtMs) {
      latestMessageByIdentityId.set(normalized.identityId, normalized);
    }
  });

  const allIdentityIds = new Set([
    ...identityById.keys(),
    ...conversationByIdentityId.keys(),
    ...customerByIdentityId.keys(),
    ...helperByIdentityId.keys(),
    ...latestMessageByIdentityId.keys(),
  ]);

  const threads = [];

  allIdentityIds.forEach((identityId) => {
    const identity = identityById.get(identityId) || null;
    const conversation = conversationByIdentityId.get(identityId) || null;
    const linkedUid = String(identity?.linkedFirebaseUid || conversation?.linkedFirebaseUid || '').trim();
    const guestPrincipalId = String(identity?.guestPrincipalId || (identityId ? `guest_${identityId}` : '')).trim();

    const helper = helperByIdentityId.get(identityId) || (linkedUid ? helperByUid.get(linkedUid) : null) || null;
    const customer = !helper
      ? (
        customerByIdentityId.get(identityId)
        || (linkedUid ? customerByUid.get(linkedUid) : null)
        || (guestPrincipalId ? customerByUid.get(guestPrincipalId) : null)
        || null
      )
      : null;

    const identityRole = String(identity?.role || conversation?.whatsappOnboarding?.role || '').trim().toLowerCase();
    const participantRole = helper
      ? 'helper'
      : (identityRole === 'helper' ? 'helper' : 'customer');
    const isGuest = participantRole === 'customer'
      ? (customer ? Boolean(customer.isGuest) : !linkedUid)
      : false;

    const targetUid = helper?.uid || customer?.uid || linkedUid || (participantRole === 'customer' ? guestPrincipalId : '');
    const displayName = (
      helper?.fullName
      || helper?.displayName
      || customer?.fullName
      || customer?.displayName
      || identity?.preferredName
      || conversation?.whatsappOnboarding?.preferredName
      || identity?.profileName
      || normalizeWhatsAppPhone(identity?.whatsappPhoneNumber || identity?.waId || helper?.whatsappPhoneNumber || customer?.whatsappPhoneNumber)
      || (participantRole === 'helper' ? 'WhatsApp Helper' : 'WhatsApp Guest')
    );

    const whatsappPhoneNumber = normalizeWhatsAppPhone(
      identity?.whatsappPhoneNumber
      || identity?.waId
      || helper?.whatsappPhoneNumber
      || customer?.whatsappPhoneNumber
      || '',
    );

    const recentTurns = buildMemoryTurnsAsMessages(conversation);
    const latestFromMemory = recentTurns.length ? recentTurns[recentTurns.length - 1] : null;
    const latestFromMessages = latestMessageByIdentityId.get(identityId) || null;
    const latestMessage = (latestFromMessages && (!latestFromMemory || latestFromMessages.createdAtMs >= latestFromMemory.createdAtMs))
      ? latestFromMessages
      : latestFromMemory;

    const lastMessageAtMs = Math.max(
      resolveTimestampMs(conversation?.lastMessageAtMs),
      resolveTimestampMs(conversation?.lastInboundMessageAtMs),
      resolveTimestampMs(identity?.lastSeenAtMs),
      latestMessage?.createdAtMs || 0,
    );

    const hasConversationData = Boolean(
      conversation
      || latestMessage
      || identity?.lastSeenAtMs,
    );
    if (!hasConversationData && !helper && !customer) return;

    const detailPath = participantRole === 'helper' && targetUid
      ? `/helpers/${encodeURIComponent(targetUid)}`
      : (targetUid ? `/customers/${encodeURIComponent(targetUid)}` : '');
    const messagesPath = participantRole === 'helper' && targetUid
      ? `/helpers/${encodeURIComponent(targetUid)}/messages`
      : (targetUid ? `/customers/${encodeURIComponent(targetUid)}/messages` : '');

    threads.push({
      identityId,
      participantRole,
      isGuest,
      targetUid,
      linkedUid,
      displayName,
      whatsappPhoneNumber,
      profileName: String(identity?.profileName || helper?.whatsappProfileName || customer?.whatsappProfileName || '').trim(),
      preferredName: String(identity?.preferredName || conversation?.whatsappOnboarding?.preferredName || '').trim(),
      email: String(helper?.email || customer?.email || '').trim(),
      city: String(helper?.city || customer?.city || '').trim(),
      currentMode: String(conversation?.currentMode || '').trim(),
      currentIntent: String(conversation?.currentIntent || '').trim(),
      humanHandoff: Boolean(conversation?.humanHandoff),
      activeServiceRequestId: String(conversation?.activeServiceRequestId || '').trim(),
      activeSupportTicketId: String(conversation?.activeSupportTicketId || '').trim(),
      lastMessageAtMs,
      lastInboundMessageAtMs: resolveTimestampMs(conversation?.lastInboundMessageAtMs),
      customerServiceWindowExpiresAtMs: resolveTimestampMs(conversation?.customerServiceWindowExpiresAtMs),
      lastMessagePreview: latestMessage?.text || 'No messages recorded yet',
      lastMessageDirection: latestMessage?.direction || '',
      recentTurnCount: recentTurns.length,
      conversation,
      identity,
      helper,
      customer,
      detailPath,
      messagesPath,
    });
  });

  return threads.sort((left, right) => (
    (right.lastMessageAtMs || 0) - (left.lastMessageAtMs || 0)
    || left.displayName.localeCompare(right.displayName)
  ));
}
