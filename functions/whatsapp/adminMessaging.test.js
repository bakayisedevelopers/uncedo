'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  executeReviewWhatsAppSafetyCase,
  executeSendAdminDirectWhatsAppMessage,
  parseAndValidateAdminAttachment,
  selectTemplateForAdminOutbound,
} = require('./adminMessaging');

function createMockDb(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([path, value]) => [path, structuredClone(value)]));

  function matchWhere(data, clauses) {
    return clauses.every(({ field, op, value }) => {
      const actual = field.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), data);
      if (op === '==') return actual === value;
      return false;
    });
  }

  function makeQuery(prefix, clauses = [], max = 50) {
    return {
      where(field, op, value) { return makeQuery(prefix, [...clauses, { field, op, value }], max); },
      limit(n) { return makeQuery(prefix, clauses, n); },
      async get() {
        const matched = [];
        for (const [path, data] of docs.entries()) {
          if (!path.startsWith(`${prefix}/`)) continue;
          const rest = path.slice(prefix.length + 1);
          if (rest.includes('/')) continue;
          if (!matchWhere(data, clauses)) continue;
          matched.push({ id: rest, exists: true, ref: docRef(path), data: () => structuredClone(data) });
        }
        return { docs: matched.slice(0, max) };
      },
    };
  }

  function collection(prefix) {
    return {
      ...makeQuery(prefix),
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
      async set(data, options = {}) {
        const current = options.merge ? (docs.get(path) || {}) : {};
        docs.set(path, { ...current, ...structuredClone(data) });
      },
    };
  }

  return {
    docs,
    collection,
    async runTransaction(fn) {
      let hasWritten = false;
      const tx = {
        async get(target) {
          if (hasWritten) {
            throw new Error('Firestore transactions require all reads to be executed before all writes.');
          }
          return target.get();
        },
        set(target, data, options) {
          hasWritten = true;
          const current = options?.merge ? (docs.get(target.path) || {}) : {};
          docs.set(target.path, { ...current, ...structuredClone(data) });
        },
        create(target, data) {
          hasWritten = true;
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

test('parseAndValidateAdminAttachment validates MIME magic bytes and rejects forged payloads', () => {
  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const parsed = parseAndValidateAdminAttachment({
    filename: 'notice.png',
    mimeType: 'image/png',
    base64Data: validPng.toString('base64'),
  });
  assert.equal(parsed.mediaType, 'image');
  assert.equal(parsed.mimeType, 'image/png');

  assert.throws(() => parseAndValidateAdminAttachment({
    filename: 'fake.pdf',
    mimeType: 'application/pdf',
    base64Data: Buffer.from('not a pdf').toString('base64'),
  }), /do not match/);

  assert.throws(() => parseAndValidateAdminAttachment({
    filename: 'script.svg',
    mimeType: 'image/svg+xml',
    base64Data: Buffer.from('<svg/>').toString('base64'),
  }), /Unsupported attachment/);
});

test('selectTemplateForAdminOutbound picks case_notice, admin_message media variants, and falls back gracefully', () => {
  const caseTpl = selectTemplateForAdminOutbound({
    templateKind: 'case_notice',
    caseReference: 'CASE-101',
    caseSubject: 'Safety Review',
    statusSummary: 'Paused',
    text: 'Please respond.',
    approvedTemplateNames: ['uncedo_case_notice'],
  });
  assert.equal(caseTpl.code, 'ok');
  assert.equal(caseTpl.templateName, 'uncedo_case_notice');

  const pdfTpl = selectTemplateForAdminOutbound({
    templateKind: 'admin_message',
    parsedAttachment: { mediaType: 'document', filename: 'report.pdf' },
    text: 'Attached policy doc.',
    approvedTemplateNames: ['uncedo_admin_message_document'],
  });
  assert.equal(pdfTpl.code, 'ok');
  assert.equal(pdfTpl.requiresMediaUpload, true);
  assert.equal(pdfTpl.templateName, 'uncedo_admin_message_document');

  const fallbackTpl = selectTemplateForAdminOutbound({
    templateKind: 'auto',
    text: 'Hi helper!',
    approvedTemplateNames: ['uncedo_support_reply'],
    env: { WHATSAPP_SUPPORT_REPLY_TEMPLATE_NAME: 'uncedo_support_reply', WHATSAPP_SUPPORT_REPLY_TEMPLATE_LANGUAGE: 'en_US' },
  });
  assert.equal(fallbackTpl.code, 'ok');
  assert.equal(fallbackTpl.templateName, 'uncedo_support_reply');
});

test('executeSendAdminDirectWhatsAppMessage sends media inside 24h window and templates outside 24h window idempotently', async () => {
  const db = createMockDb({
    'whatsappUserLinks/helper_1': { uid: 'helper_1', identityId: 'id_helper_1' },
    'whatsappIdentities/id_helper_1': { waId: '27820001111', phoneNumberId: 'pn_1', linkedFirebaseUid: 'helper_1' },
    'whatsappConversations/id_helper_1': { lastInboundMessageAtMs: Date.now() },
  });

  const savedFiles = [];
  const storageBucket = {
    file(path) {
      return {
        async save(buf, opts) { savedFiles.push({ path, len: buf.length, contentType: opts.contentType }); },
      };
    },
  };

  let sentMediaCall = null;
  let sentTemplateCall = null;
  const secrets = {
    phoneNumberId: 'pn_1',
    approvedTemplateNames: ['uncedo_admin_message_document', 'uncedo_case_notice'],
  };

  const fakeClient = {
    async sendText() { return { messageId: 'wamid.text1' }; },
    async sendMedia(args) { sentMediaCall = args; return { messageId: 'wamid.media1' }; },
    async uploadTemplateMedia() { return { mediaId: 'meta_media_99', mediaType: 'document', mimeType: 'application/pdf' }; },
    async sendTemplate(args) { sentTemplateCall = args; return { messageId: 'wamid.tpl1' }; },
  };

  const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
  const inWindowRes = await executeSendAdminDirectWhatsAppMessage({
    db,
    admin: mockAdmin,
    storageBucket,
    adminUid: 'admin_1',
    data: {
      targetUid: 'helper_1',
      replyId: 'reply_in_win_1',
      text: 'Here is your compliance letter.',
      attachment: { filename: 'letter.pdf', mimeType: 'application/pdf', base64Data: validPdf.toString('base64') },
    },
    getWhatsAppMetaClient: () => ({ client: fakeClient, secrets }),
    getWhatsAppSecrets: () => secrets,
    isWithinCustomerServiceWindow: (ms) => ms > 0,
    classifyMetaDeliveryError: () => 'failed',
  });

  assert.equal(inWindowRes.sent, true);
  assert.equal(inWindowRes.deliveryMode, 'media');
  assert.equal(sentMediaCall.filename, 'letter.pdf');
  assert.equal(savedFiles.length, 1);

  // Idempotent repeat returns idempotent: true without sending twice
  sentMediaCall = null;
  const dupRes = await executeSendAdminDirectWhatsAppMessage({
    db,
    admin: mockAdmin,
    adminUid: 'admin_1',
    data: {
      targetUid: 'helper_1',
      replyId: 'reply_in_win_1',
      text: 'Here is your compliance letter.',
    },
    getWhatsAppMetaClient: () => ({ client: fakeClient, secrets }),
    getWhatsAppSecrets: () => secrets,
    isWithinCustomerServiceWindow: () => true,
  });
  assert.equal(dupRes.idempotent, true);
  assert.equal(sentMediaCall, null);

  // Outside 24h window with PDF attachment -> uploads template media & sends uncedo_admin_message_document
  const outWindowRes = await executeSendAdminDirectWhatsAppMessage({
    db,
    admin: mockAdmin,
    adminUid: 'admin_1',
    data: {
      targetUid: 'helper_1',
      replyId: 'reply_out_win_1',
      text: 'Please review the attached safety policy.',
      attachment: { filename: 'policy.pdf', mimeType: 'application/pdf', base64Data: validPdf.toString('base64') },
    },
    getWhatsAppMetaClient: () => ({ client: fakeClient, secrets }),
    getWhatsAppSecrets: () => secrets,
    isWithinCustomerServiceWindow: () => false,
    env: {},
  });
  assert.equal(outWindowRes.deliveryMode, 'template');
  assert.equal(outWindowRes.templateName, 'uncedo_admin_message_document');
  assert.equal(sentTemplateCall.name, 'uncedo_admin_message_document');
});

test('executeReviewWhatsAppSafetyCase approves suspension or lifts freeze and refreshes helper dispatch index', async () => {
  const ticketId = 'wa_support_0123456789abcdef0123456789abcdef';
  const db = createMockDb({
    [`supportTickets/${ticketId}`]: {
      ticketId,
      caseReference: 'CASE-ABC123',
      identityId: 'id_reporter',
      requestId: 'req_1',
      category: 'safety_incident',
      status: 'open',
      metadata: {
        reportedRole: 'helper',
        reportedUid: 'helper_1',
        reportedIdentityId: 'id_helper_1',
        pendingAdminSuspension: true,
        incidentType: 'harassment_or_intimidation',
      },
    },
    'whatsappConversations/id_reporter': { currentMode: 'human_handoff', humanHandoff: true },
    'users/helper_1': { uid: 'helper_1', matchingFrozen: true, dispatchPaused: true },
    'whatsappIdentities/id_helper_1': { waId: '27820001111' },
  });

  const rebuiltFor = [];
  const notices = [];

  const liftRes = await executeReviewWhatsAppSafetyCase({
    db,
    admin: mockAdmin,
    adminUid: 'admin_1',
    data: { ticketId, decision: 'lift_freeze', adminNotes: 'Verified misunderstanding.' },
    onHelperFreezeUpdated: async (uid) => { rebuiltFor.push(uid); },
    sendParticipantNotice: async (p) => { notices.push(p); return true; },
    createUserNotificationOnce: async () => {},
  });

  assert.equal(liftRes.outcome, 'freeze_lifted');
  assert.equal(liftRes.participantNotified, true);
  assert.deepEqual(rebuiltFor, ['helper_1']);
  assert.equal(db.docs.get('users/helper_1').matchingFrozen, false);
  assert.equal(db.docs.get('users/helper_1').dispatchPaused, false);
  assert.equal(db.docs.get('users/helper_1').adminStatus, 'active');
  assert.equal(db.docs.get('whatsappConversations/id_reporter').humanHandoff, false);

  const suspendRes = await executeReviewWhatsAppSafetyCase({
    db,
    admin: mockAdmin,
    adminUid: 'admin_2',
    data: { ticketId, decision: 'approve_suspension', adminNotes: 'Confirmed violation.' },
    onHelperFreezeUpdated: async (uid) => { rebuiltFor.push(uid); },
    sendParticipantNotice: async (p) => { notices.push(p); return true; },
    createUserNotificationOnce: async () => {},
  });

  assert.equal(suspendRes.outcome, 'suspension_approved');
  assert.equal(db.docs.get('users/helper_1').suspended, true);
  assert.equal(db.docs.get('users/helper_1').adminStatus, 'suspended');
  assert.equal(db.docs.get('users/helper_1').onlineStatus, 'offline');
  assert.equal(db.docs.get('users/helper_1').locationSharingEnabled, false);
  assert.equal(db.docs.get('users/helper_1').matchingFrozen, true);
  assert.equal(db.docs.get('users/helper_1').suspensionNotes, 'Confirmed violation.');
  assert.equal(db.docs.get(`supportTickets/${ticketId}`).moderationOutcome, 'suspension_approved');
});

test('executeSendAdminDirectWhatsAppMessage anchors conversation humanHandoff to the replied support ticket', async () => {
  const ticketId = 'wa_support_fedcba9876543210fedcba9876543210';
  const db = createMockDb({
    [`supportTickets/${ticketId}`]: {
      ticketId,
      caseReference: 'CASE-555',
      identityId: 'id_cust_1',
      category: 'safety_incident',
      status: 'open',
      keepAiActive: false,
    },
    'whatsappIdentities/id_cust_1': { waId: '27821112222', phoneNumberId: 'pn_1', linkedFirebaseUid: 'cust_1' },
    'whatsappConversations/id_cust_1': { lastInboundMessageAtMs: Date.now(), humanHandoff: false, activeSupportTicketId: null },
  });
  const secrets = { phoneNumberId: 'pn_1', approvedTemplateNames: [] };
  const fakeClient = {
    async sendText() { return { messageId: 'wamid.admin_reply_1' }; },
  };

  const res = await executeSendAdminDirectWhatsAppMessage({
    db,
    admin: mockAdmin,
    adminUid: 'admin_1',
    data: {
      ticketId,
      identityId: 'id_cust_1',
      replyId: 'reply_ticket_anchor_1',
      text: 'Can you share any photo of the damage?',
    },
    getWhatsAppMetaClient: () => ({ client: fakeClient, secrets }),
    getWhatsAppSecrets: () => secrets,
    isWithinCustomerServiceWindow: () => true,
    classifyMetaDeliveryError: () => 'failed',
  });

  assert.equal(res.sent, true);
  assert.equal(db.docs.get(`supportTickets/${ticketId}`).status, 'waiting_on_customer');
  const conv = db.docs.get('whatsappConversations/id_cust_1');
  assert.equal(conv.humanHandoff, true);
  assert.equal(conv.activeSupportTicketId, ticketId);
  assert.equal(conv.currentMode, 'human_handoff');
});
