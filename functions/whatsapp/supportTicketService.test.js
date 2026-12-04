'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createOrAppendWhatsAppSupportMessage,
  normalizeSupportMessage,
  normalizeTicketCategory,
  normalizeTicketPriority,
  supportTicketId,
} = require('./supportTicketService');

function createMockDb(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([path, value]) => [path, structuredClone(value)]));
  function collection(prefix) {
    return {
      doc(id) { return docRef(`${prefix}/${id}`); },
    };
  }
  function docRef(path) {
    return {
      id: path.split('/').pop(),
      path,
      collection(sub) { return collection(`${path}/${sub}`); },
      async get() {
        const val = docs.get(path);
        return { id: path.split('/').pop(), exists: val !== undefined, ref: docRef(path), data: () => structuredClone(val) };
      },
    };
  }
  return {
    docs,
    collection,
    async runTransaction(fn) {
      const tx = {
        async get(target) { return target.get(); },
        set(target, data, options) {
          const current = options?.merge ? (docs.get(target.path) || {}) : {};
          docs.set(target.path, { ...current, ...structuredClone(data) });
        },
        create(target, data) {
          docs.set(target.path, structuredClone(data));
        },
      };
      return fn(tx);
    },
  };
}

const mockAdmin = {
  firestore: {
    FieldValue: {
      serverTimestamp: () => 'SERVER_TS',
    },
  },
};

test('support ticket IDs are deterministic and do not expose WhatsApp identifiers', () => {
  const first = supportTicketId('wa-ident-123456', 'wa-event-abcdef');
  const retry = supportTicketId('wa-ident-123456', 'wa-event-abcdef');
  assert.equal(first, retry);
  assert.match(first, /^wa_support_[a-f0-9]{32}$/);
  assert.equal(first.includes('123456'), false);
});

test('support message records are bounded and retain only safe media metadata', () => {
  const result = normalizeSupportMessage({
    type: 'image',
    text: `${'x'.repeat(4200)}\u0000`,
    media: { mediaId: 'meta-media-id', assetId: 'wa_asset_123', storagePath: 'whatsapp-private/a/b.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg', sha256: 'private-hash' },
  });
  assert.equal(result.text.length, 4000);
  assert.equal(result.media.assetId, 'wa_asset_123');
  assert.equal(result.media.storagePath, 'whatsapp-private/a/b.jpg');
  assert.equal('mediaId' in result.media, false);
  assert.equal('sha256' in result.media, false);
});

test('ticket category and priority normalize safely with safety defaults', () => {
  assert.equal(normalizeTicketCategory('bug_report'), 'bug_report');
  assert.equal(normalizeTicketCategory('unknown_cat'), 'general_support');
  assert.equal(normalizeTicketPriority('', 'safety_incident'), 'urgent');
  assert.equal(normalizeTicketPriority('', 'payment_discrepancy'), 'high');
  assert.equal(normalizeTicketPriority('', 'bug_report'), 'normal');
});

test('follow-up customer messages in human handoff append to the open safety ticket, reopen waiting_on_customer, and allow non-latest bursts', async () => {
  const identityId = 'wa_ident_cust_1';
  const ticketId = 'wa_support_0123456789abcdef0123456789abcdef';
  const db = createMockDb({
    [`whatsappConversations/${identityId}`]: {
      humanHandoff: true,
      currentMode: 'human_handoff',
      activeSupportTicketId: ticketId,
      lastInboundEventId: 'evt_3',
    },
    [`supportTickets/${ticketId}`]: {
      ticketId,
      caseReference: 'CASE-SAFE99',
      category: 'safety_incident',
      priority: 'urgent',
      status: 'waiting_on_customer',
      subject: '[URGENT Safety Case CASE-SAFE99] Helper arrived intoxicated',
      assignedAdminUid: 'admin_1',
      unreadCount: 0,
      lastMessageAtMs: 1000,
    },
    'whatsappMessages/evt_2': { eventId: 'evt_2', identityId },
  });
  const conversationRef = db.collection('whatsappConversations').doc(identityId);

  const res = await createOrAppendWhatsAppSupportMessage({
    db,
    admin: mockAdmin,
    identityId,
    conversationRef,
    eventId: 'evt_2',
    principalId: 'cust_1',
    linkedUid: 'cust_1',
    role: 'customer',
    inbound: { text: 'Yes, I am safe now, he left.', type: 'text' },
    preserveActiveCategory: true,
    allowNonLatestInbound: true,
    now: 2000,
  });

  assert.equal(res.ticketId, ticketId);
  assert.equal(res.category, 'safety_incident');
  assert.equal(res.created, false);
  const updatedTicket = db.docs.get(`supportTickets/${ticketId}`);
  assert.equal(updatedTicket.category, 'safety_incident');
  assert.equal(updatedTicket.status, 'in_progress');
  assert.equal(updatedTicket.subject, '[URGENT Safety Case CASE-SAFE99] Helper arrived intoxicated');
  assert.equal(updatedTicket.unreadCount, 1);
  assert.equal(db.docs.get(`supportTickets/${ticketId}/messages/evt_2`).text, 'Yes, I am safe now, he left.');
  assert.equal(db.docs.get('whatsappMessages/evt_2').supportTicketId, ticketId);
  assert.equal(db.docs.get(`whatsappConversations/${identityId}`).activeSupportTicketId, ticketId);
});
