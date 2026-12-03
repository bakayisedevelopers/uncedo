'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  executeInspectBookingBlockerAndResumeDraft,
  executePlatformHelpAndFaqs,
  executeReportSafetyOrConductIncident,
  executeReportSystemBug,
  executeVerifyAndReconcileRequestPayment,
} = require('./supportOperations');

function createMockDb(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([path, value]) => [path, structuredClone(value)]));

  function matchWhere(data, clauses) {
    return clauses.every(({ field, op, value }) => {
      const actual = field.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), data);
      if (op === '==') return actual === value;
      if (op === 'in') return Array.isArray(value) && value.includes(actual);
      return false;
    });
  }

  function makeQuery(prefix, clauses = [], max = 50) {
    return {
      where(field, op, value) {
        return makeQuery(prefix, [...clauses, { field, op, value }], max);
      },
      orderBy() { return this; },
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
    const query = makeQuery(prefix);
    return {
      ...query,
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
      increment: (n) => n,
    },
  },
};

test('executePlatformHelpAndFaqs combines published supportArticles and Uncedo policies', async () => {
  const db = createMockDb({
    'supportArticles/art_1': { title: 'Waiting grace period rules', category: 'waiting', summary: 'First 10 minutes after arrival are free.', status: 'published' },
    'supportArticles/art_draft': { title: 'Internal draft waiting test', category: 'waiting', summary: 'Should be hidden.', status: 'draft' },
  });

  const res = await executePlatformHelpAndFaqs({ db, query: 'waiting 10 minutes fee', topic: 'waiting' });
  assert.equal(res.code, 'found');
  assert.equal(res.articles.some((a) => a.id === 'art_1'), true);
  assert.equal(res.articles.some((a) => a.id === 'art_draft'), false);
  assert.equal(res.policyNotes.length > 0, true);
});

test('executeReportSystemBug logs bug_report ticket while keeping AI active', async () => {
  const db = createMockDb({
    'whatsappConversations/id_1': { currentMode: 'ai_assistant', activeServiceRequestId: '', lastInboundEventId: 'evt_bug_1' },
  });
  const convRef = db.collection('whatsappConversations').doc('id_1');

  const res = await executeReportSystemBug({
    db,
    admin: mockAdmin,
    identityId: 'id_1',
    conversationRef: convRef,
    eventId: 'evt_bug_1',
    callerIdentity: { role: 'customer', linkedFirebaseUid: 'cust_1' },
    summary: 'Confirm button stays grayed out on address step.',
    screenOrFlow: 'WhatsApp booking address',
    severity: 'high',
  });

  assert.equal(res.code, 'reported');
  assert.equal(res.category, 'bug_report');
  assert.equal(res.severity, 'high');
  assert.equal(res.aiRemainsActive, true);

  const convAfter = db.docs.get('whatsappConversations/id_1');
  assert.equal(convAfter.currentMode, 'ai_assistant');
  const ticketDoc = db.docs.get(`supportTickets/${res.ticketId}`);
  assert.equal(ticketDoc.category, 'bug_report');
  assert.equal(ticketDoc.priority, 'high');
  assert.equal(ticketDoc.keepAiActive, true);
});

test('executeInspectBookingBlockerAndResumeDraft identifies unpaid blockers and resumes drafts when clear', async () => {
  const db = createMockDb({
    'users/cust_1': { uid: 'cust_1', bookingFrozen: false, accountStatus: 'active' },
    'whatsappIdentities/id_1': { linkedFirebaseUid: 'cust_1' },
    'whatsappConversations/id_1': { currentMode: 'general' },
    'whatsappBookingDrafts/id_1': {
      serviceId: 'car_wash',
      selectedOptionId: 'full',
      answers: { vehicle_type: 'suv' },
      status: 'collecting_details',
    },
  });

  const blockedRes = await executeInspectBookingBlockerAndResumeDraft({
    db,
    admin: mockAdmin,
    identityId: 'id_1',
    identity: { linkedFirebaseUid: 'cust_1' },
    conversationRef: db.collection('whatsappConversations').doc('id_1'),
    action: 'resume_draft',
    findUnpaidCompletedRequest: async () => ({
      unpaidRequestId: 'req_unpaid',
      requestReference: 'UNC-111',
      unpaidAmount: 250,
      request: { id: 'req_unpaid', customerId: 'cust_1' },
    }),
    buildPaymentLink: async () => 'https://uncedo.example.test/pay/req_unpaid',
    catalog: [{ id: 'car_wash', label: 'Car Wash' }],
    getQuestionnaireForSelection: () => [{ id: 'service_address', prompt: 'What is the service address?', required: true }],
  });

  assert.equal(blockedRes.code, 'blocked');
  assert.equal(blockedRes.blockedBy, 'unpaid_request');
  assert.equal(blockedRes.paymentUrl, 'https://uncedo.example.test/pay/req_unpaid');
  assert.equal(blockedRes.hasResumableDraft, true);

  const resumedRes = await executeInspectBookingBlockerAndResumeDraft({
    db,
    admin: mockAdmin,
    identityId: 'id_1',
    identity: { linkedFirebaseUid: 'cust_1' },
    conversationRef: db.collection('whatsappConversations').doc('id_1'),
    action: 'resume_draft',
    findUnpaidCompletedRequest: async () => null,
    catalog: [{ id: 'car_wash', label: 'Car Wash' }],
    getQuestionnaireForSelection: () => [{ id: 'service_address', prompt: 'What is the service address?', required: true }],
  });

  assert.equal(resumedRes.code, 'draft_resumed');
  assert.equal(resumedRes.draftServiceId, 'car_wash');
  assert.equal(db.docs.get('whatsappConversations/id_1').currentMode, 'booking_intake');
});

test('executeVerifyAndReconcileRequestPayment settles verified Paystack reference and notifies helper', async () => {
  const db = createMockDb({
    'users/cust_1': { uid: 'cust_1', email: 'customer@example.test' },
    'whatsappIdentities/id_1': { linkedFirebaseUid: 'cust_1' },
    'servicePaymentOperations/req_1': { status: 'unpaid' },
    'servicePaymentOperations/req_1/attempts/att_1': {
      attemptId: 'att_1',
      paystackReference: 'PSK_REF_999',
      amountMinor: 25000,
    },
  });

  let settledWith = null;
  let postEffectsCalled = false;
  let helperWaNotified = false;
  let helperInAppNotified = false;

  const res = await executeVerifyAndReconcileRequestPayment({
    db,
    admin: mockAdmin,
    identityId: 'id_1',
    identity: { linkedFirebaseUid: 'cust_1' },
    conversationRef: db.collection('whatsappConversations').doc('id_1'),
    eventId: 'evt_pay_1',
    requestId: 'req_1',
    paystackSecretKey: 'sk_test_mock',
    getRequestForIdentity: async () => ({
      code: 'found',
      request: {
        id: 'req_1',
        publicRequestReference: 'UNC-888',
        serviceSummary: 'Home Cleaning',
        customerId: 'cust_1',
        totalAmount: 250,
        status: 'completed',
        paymentStatus: 'unpaid',
        helperAssignment: { helperId: 'helper_1' },
      },
    }),
    verifyPaystackTransaction: async ({ reference, amountMinor }) => {
      assert.equal(reference, 'PSK_REF_999');
      assert.equal(amountMinor, 25000);
      return {
        outcome: 'success',
        transaction: { id: 987654, status: 'success', amount: 25000, currency: 'ZAR' },
      };
    },
    settleRequestPayment: async (input) => {
      settledWith = input;
      return { action: 'settled', receiptId: 'rcpt_1', amount: 250, method: 'card_checkout' };
    },
    issuePaidRequestPostEffects: async () => { postEffectsCalled = true; },
    createUserNotificationOnce: async () => { helperInAppNotified = true; },
    sendHelperPaymentConfirmation: async ({ helperId }) => {
      assert.equal(helperId, 'helper_1');
      helperWaNotified = true;
      return true;
    },
  });

  assert.equal(res.code, 'reconciled');
  assert.equal(settledWith.gatewayReference, 'PSK_REF_999');
  assert.equal(postEffectsCalled, true);
  assert.equal(helperInAppNotified, true);
  assert.equal(helperWaNotified, true);
  assert.equal(res.helperNotified, true);
});

test('executeVerifyAndReconcileRequestPayment rejects foreign customer-supplied reference and logs ticket when user claims debit', async () => {
  const db = createMockDb({
    'users/cust_1': { uid: 'cust_1', email: 'customer@example.test' },
    'whatsappConversations/id_1': { currentMode: 'ai_assistant', lastInboundEventId: 'evt_pay_2' },
    'paystackReconciledReferences/FOREIGN_REF': { requestId: 'req_other' },
  });

  const res = await executeVerifyAndReconcileRequestPayment({
    db,
    admin: mockAdmin,
    identityId: 'id_1',
    identity: { linkedFirebaseUid: 'cust_1' },
    conversationRef: db.collection('whatsappConversations').doc('id_1'),
    eventId: 'evt_pay_2',
    requestId: 'req_1',
    paystackReference: 'FOREIGN_REF',
    note: 'R250 left my bank card.',
    paystackSecretKey: 'sk_test_mock',
    getRequestForIdentity: async () => ({
      code: 'found',
      request: {
        id: 'req_1',
        publicRequestReference: 'UNC-889',
        serviceSummary: 'Car Wash',
        customerId: 'cust_1',
        totalAmount: 250,
        status: 'completed',
        paymentStatus: 'unpaid',
      },
    }),
    verifyPaystackTransaction: async () => { throw new Error('Should not verify reference claimed by another request'); },
    buildPaymentLink: async () => 'https://uncedo.example.test/pay/req_1',
  });

  assert.equal(res.code, 'not_confirmed_ticket_logged');
  assert.equal(res.paystackStatus, 'reference_bound_to_other_request');
  assert.ok(res.ticketId);
  assert.equal(db.docs.get('whatsappConversations/id_1').currentMode, 'ai_assistant');
});

test('executeReportSafetyOrConductIncident freezes helper matching pending admin approval and sends notice', async () => {
  const db = createMockDb({
    'users/helper_1': { uid: 'helper_1', role: 'helper', dispatchPaused: false, matchingFrozen: false },
    'whatsappUserLinks/helper_1': { uid: 'helper_1', identityId: 'id_helper_1' },
    'whatsappConversations/id_cust_1': { currentMode: 'ai_assistant', lastInboundEventId: 'evt_safe_1' },
  });

  let dispatchRebuiltFor = '';
  let noticeSent = null;

  const res = await executeReportSafetyOrConductIncident({
    db,
    admin: mockAdmin,
    identityId: 'id_cust_1',
    identity: { role: 'customer', linkedFirebaseUid: 'cust_1' },
    conversationRef: db.collection('whatsappConversations').doc('id_cust_1'),
    eventId: 'evt_safe_1',
    requestId: 'req_safe_1',
    summary: 'Helper yelled at me and refused to leave.',
    incidentType: 'harassment_or_intimidation',
    getRequestForIdentity: async () => ({
      code: 'found',
      request: {
        id: 'req_safe_1',
        publicRequestReference: 'UNC-777',
        customerId: 'cust_1',
        helperAssignment: { helperId: 'helper_1' },
      },
    }),
    onHelperFreezeUpdated: async (uid) => { dispatchRebuiltFor = uid; },
    sendParticipantNotice: async (payload) => { noticeSent = payload; return true; },
    createUserNotificationOnce: async () => {},
  });

  assert.equal(res.code, 'incident_recorded');
  assert.equal(res.reportedRole, 'helper');
  assert.equal(res.freezeApplied, true);
  assert.equal(res.pendingAdminSuspension, true);
  assert.equal(res.reportedPartyNotified, true);
  assert.equal(dispatchRebuiltFor, 'helper_1');
  assert.equal(noticeSent.identityId, 'id_helper_1');

  const helperDoc = db.docs.get('users/helper_1');
  assert.equal(helperDoc.matchingFrozen, true);
  assert.equal(helperDoc.dispatchPaused, true);
  assert.equal(helperDoc.freezeCaseId, res.caseReference);

  const ticketDoc = db.docs.get(`supportTickets/${res.ticketId}`);
  assert.equal(ticketDoc.category, 'safety_incident');
  assert.equal(ticketDoc.priority, 'urgent');
  assert.equal(ticketDoc.metadata.pendingAdminSuspension, true);
});
