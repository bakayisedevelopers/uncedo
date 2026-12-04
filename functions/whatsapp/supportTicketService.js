'use strict';

const { createHash } = require('node:crypto');

const ALLOWED_TICKET_CATEGORIES = new Set([
  'general_support',
  'bug_report',
  'payment_discrepancy',
  'booking_blocker',
  'safety_incident',
]);

const ALLOWED_TICKET_PRIORITIES = new Set([
  'normal',
  'high',
  'urgent',
]);

function supportTicketId(identityId, eventId, prefix = 'wa_support_') {
  return `${prefix}${createHash('sha256').update(`${identityId}:${eventId}`).digest('hex').slice(0, 32)}`;
}

function normalizeTicketCategory(value) {
  const normalized = String(value || 'general_support').trim().toLowerCase();
  return ALLOWED_TICKET_CATEGORIES.has(normalized) ? normalized : 'general_support';
}

function normalizeTicketPriority(value, category = 'general_support') {
  const normalized = String(value || '').trim().toLowerCase();
  if (ALLOWED_TICKET_PRIORITIES.has(normalized)) return normalized;
  if (category === 'safety_incident') return 'urgent';
  if (category === 'payment_discrepancy') return 'high';
  return 'normal';
}

function normalizeSupportMessage(inbound = {}) {
  const text = String(inbound.text || inbound.media?.caption || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, 4000);
  return {
    text,
    type: String(inbound.type || 'text').slice(0, 40),
    media: inbound.media ? {
      mimeType: String(inbound.media.mimeType || '').slice(0, 120),
      filename: String(inbound.media.filename || '').slice(0, 200),
      assetId: String(inbound.media.assetId || '').slice(0, 160),
      storagePath: String(inbound.media.storagePath || '').startsWith('whatsapp-private/')
        ? String(inbound.media.storagePath).slice(0, 500)
        : '',
    } : null,
  };
}

async function createOrAppendWhatsAppSupportMessage({
  db, admin, identityId, conversationRef, eventId, principalId, linkedUid = '', role = 'customer',
  requestId = '', inbound = {}, escalationReason = '', category = '', priority = '',
  caseReference: requestedCaseReference = '', keepAiActive = false, metadata = null, forceNewTicket = false,
  preserveActiveCategory = false, allowNonLatestInbound = false, now = Date.now(),
} = {}) {
  if (!db || !admin || !identityId || !conversationRef || !eventId) throw new Error('Support ticket context is incomplete.');
  const message = normalizeSupportMessage(inbound);
  const explicitCategory = !preserveActiveCategory && String(category || '').trim()
    ? normalizeTicketCategory(category)
    : '';
  const defaultCategory = normalizeTicketCategory(category || 'general_support');
  const pauseAiForHumanHandoff = keepAiActive !== true;
  const safeMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;

  return db.runTransaction(async (transaction) => {
    const rootMessageRef = db.collection('whatsappMessages').doc(eventId);
    const [currentConversation, rootMessageSnapshot] = await Promise.all([
      transaction.get(conversationRef), transaction.get(rootMessageRef),
    ]);
    const isCurrentInbound = !currentConversation.exists
      || String(currentConversation.data()?.lastInboundEventId || '') === eventId;
    if (!allowNonLatestInbound && !isCurrentInbound) {
      return { ticketId: String(currentConversation.data()?.activeSupportTicketId || ''), duplicate: true, stale: true };
    }
    const activeTicketId = forceNewTicket ? '' : String(currentConversation.data()?.activeSupportTicketId || '').trim();
    let ticketId = activeTicketId || supportTicketId(identityId, `${defaultCategory}:${eventId}`);
    let ticketRef = db.collection('supportTickets').doc(ticketId);
    let currentTicket = activeTicketId ? await transaction.get(ticketRef) : null;
    const existingStatus = String(currentTicket?.data()?.status || '').toLowerCase();
    const existingOpen = Boolean(currentTicket?.exists && !['closed', 'resolved'].includes(existingStatus));
    const existingCategory = existingOpen ? normalizeTicketCategory(currentTicket.data()?.category) : '';
    const categoryMismatch = Boolean(existingOpen && explicitCategory && existingCategory !== explicitCategory);
    if (!existingOpen || categoryMismatch) {
      ticketId = supportTicketId(identityId, `${defaultCategory}:${eventId}`);
      ticketRef = db.collection('supportTickets').doc(ticketId);
      currentTicket = await transaction.get(ticketRef);
    }
    const ticketMessageRef = ticketRef.collection('messages').doc(eventId);
    const existingMessage = await transaction.get(ticketMessageRef);
    if (existingMessage.exists) return { ticketId, duplicate: true };
    const timestamp = admin.firestore.FieldValue.serverTimestamp();
    const isNew = !currentTicket.exists;
    const resolvedCategory = isNew
      ? defaultCategory
      : normalizeTicketCategory(currentTicket?.data()?.category || defaultCategory);
    const resolvedPriority = isNew
      ? normalizeTicketPriority(priority, resolvedCategory)
      : normalizeTicketPriority(currentTicket?.data()?.priority || priority, resolvedCategory);
    const currentStatus = String(currentTicket?.data()?.status || 'open').toLowerCase();
    const nextStatus = isNew
      ? 'open'
      : (currentStatus === 'waiting_on_customer'
        ? (currentTicket?.data()?.assignedAdminUid ? 'in_progress' : 'open')
        : (currentStatus || 'open'));
    const existingSubject = String(currentTicket?.data()?.subject || '').trim();
    const messageSubject = String(message.text || 'WhatsApp support request').split('\n')[0].slice(0, 180);
    const caseReference = String(
      currentTicket?.data()?.caseReference
      || requestedCaseReference
      || `CASE-${ticketId.slice(-6).toUpperCase()}`,
    ).trim();
    const resolvedLastMessageAtMs = isNew
      ? now
      : Math.max(Number(currentTicket?.data()?.lastMessageAtMs || 0), now);
    const ticketData = {
      ticketId,
      caseReference,
      channel: 'whatsapp',
      identityId,
      linkedUid: String(linkedUid || '') || null,
      principalId: String(principalId || '') || null,
      role: String(role || 'customer').slice(0, 40),
      requestId: String(requestId || currentTicket?.data()?.requestId || '') || null,
      category: resolvedCategory,
      priority: resolvedPriority,
      keepAiActive: !pauseAiForHumanHandoff,
      status: nextStatus,
      subject: isNew ? messageSubject : (existingSubject || messageSubject),
      lastMessageAtMs: resolvedLastMessageAtMs,
      lastMessageSenderType: 'user',
      ...(escalationReason ? { escalationReason: String(escalationReason).slice(0, 300), aiSummary: String(message.text || escalationReason).slice(0, 500) } : {}),
      ...(safeMetadata ? { ...safeMetadata, metadata: safeMetadata } : {}),
      unreadCount: Number(currentTicket?.data()?.unreadCount || 0) + 1,
      updatedAt: timestamp,
      ...(isNew ? { createdAt: timestamp, assignedAdminUid: null, sourceEventId: eventId } : {}),
    };
    transaction.set(ticketRef, ticketData, { merge: true });
    if (rootMessageSnapshot.exists) {
      transaction.set(rootMessageRef, {
        ticketId,
        requestId: requestId || rootMessageSnapshot.data()?.requestId || null,
        supportTicketId: ticketId,
        updatedAt: timestamp,
      }, { merge: true });
    }
    transaction.create(ticketMessageRef, {
      messageId: eventId,
      senderType: 'user',
      senderUid: linkedUid || null,
      ...message,
      createdAt: timestamp,
      createdAtMs: now,
    });
    if (pauseAiForHumanHandoff) {
      transaction.set(conversationRef, {
        currentMode: 'human_handoff',
        currentIntent: resolvedCategory === 'safety_incident' ? 'safety_incident' : 'human_escalation',
        activeSupportTicketId: ticketId,
        humanHandoff: true,
        updatedAt: timestamp,
      }, { merge: true });
    } else {
      transaction.set(conversationRef, {
        lastLoggedSupportTicketId: ticketId,
        updatedAt: timestamp,
      }, { merge: true });
    }
    return {
      ticketId,
      caseReference: ticketData.caseReference,
      category: ticketData.category,
      priority: ticketData.priority,
      keepAiActive: !pauseAiForHumanHandoff,
      created: isNew,
      duplicate: false,
    };
  });
}

module.exports = {
  ALLOWED_TICKET_CATEGORIES,
  ALLOWED_TICKET_PRIORITIES,
  createOrAppendWhatsAppSupportMessage,
  normalizeSupportMessage,
  normalizeTicketCategory,
  normalizeTicketPriority,
  supportTicketId,
};
