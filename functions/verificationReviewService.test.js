'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  finalizeVerificationJobReview,
  parseVerificationReviewStarReply,
} = require('./verificationReviewService');

function createFirestoreMock(seed = {}) {
  const documents = new Map(Object.entries(seed).map(([path, value]) => [path, structuredClone(value)]));
  const makeRef = (path) => ({
    path,
    id: path.split('/').pop(),
    async get() {
      const value = documents.get(path);
      return { id: path.split('/').pop(), exists: value !== undefined, data: () => structuredClone(value) };
    },
  });
  const executeQuery = (collectionName, filters) => {
    const prefix = `${collectionName}/`;
    const docs = [...documents.entries()]
      .filter(([path, value]) => path.startsWith(prefix) && filters.every(([field, operator, expected]) => {
        if (operator === '==') return value[field] === expected;
        if (operator === 'in') return expected.includes(value[field]);
        return false;
      }))
      .map(([path, value]) => ({ id: path.slice(prefix.length), exists: true, ref: makeRef(path), data: () => structuredClone(value) }));
    return { docs, empty: docs.length === 0 };
  };
  const makeQuery = (collectionName, filters = []) => ({
    collectionName,
    filters,
    where(field, operator, value) { return makeQuery(collectionName, [...filters, [field, operator, value]]); },
    async get() { return executeQuery(collectionName, filters); },
  });
  return {
    collection(name) {
      return {
        doc(id) { return makeRef(`${name}/${id}`); },
        where(field, operator, value) { return makeQuery(name, [[field, operator, value]]); },
      };
    },
    async runTransaction(work) {
      const writes = [];
      let writeStarted = false;
      const transaction = {
        async get(target) {
          if (writeStarted) {
            throw new Error('Firestore transactions require all reads to be executed before all writes.');
          }
          if (target.collectionName) {
            return executeQuery(target.collectionName, target.filters);
          }
          const value = documents.get(target.path);
          return { id: target.id, exists: value !== undefined, data: () => structuredClone(value) };
        },
        create(ref, value) { writeStarted = true; writes.push(['create', ref.path, value]); },
        set(ref, value, options) { writeStarted = true; writes.push(['set', ref.path, value, options]); },
        update(ref, value) { writeStarted = true; writes.push(['update', ref.path, value]); },
      };
      const result = await work(transaction);
      for (const [operation, path, value, options] of writes) {
        if (operation === 'create' && documents.has(path)) throw new Error(`already exists: ${path}`);
        if (operation === 'update' && !documents.has(path)) throw new Error(`missing: ${path}`);
        documents.set(path, operation === 'set' && !options?.merge
          ? structuredClone(value)
          : { ...(documents.get(path) || {}), ...structuredClone(value) });
      }
      return result;
    },
    documents,
  };
}

const mockAdmin = {
  firestore: {
    FieldValue: {
      serverTimestamp: () => 'server-time',
    },
  },
};

test('parseVerificationReviewStarReply parses button IDs and plain 1-5 text replies', () => {
  assert.deepEqual(
    parseVerificationReviewStarReply({ buttonId: 'wa_vrev_rate_req_123_5' }),
    { requestId: 'req_123', rating: 5 },
  );
  assert.deepEqual(
    parseVerificationReviewStarReply({ text: '4 stars' }),
    { requestId: '', rating: 4 },
  );
  assert.deepEqual(
    parseVerificationReviewStarReply({ text: '2/5' }),
    { requestId: '', rating: 2 },
  );
  assert.equal(parseVerificationReviewStarReply({ text: '6' }), null);
  assert.equal(parseVerificationReviewStarReply({ text: 'great job' }), null);
});

test('finalizeVerificationJobReview requires at least one uploaded photo', async () => {
  const db = createFirestoreMock({
    'serviceRequests/req-1': { isVerificationJob: true },
  });
  const result = await finalizeVerificationJobReview({
    db,
    admin: mockAdmin,
    requestId: 'req-1',
    rating: 5,
    comment: 'Great!',
    uploadedPhotos: [],
  });
  assert.equal(result.code, 'photos-required');
});

test('4-5 star verification review approves target offering + linked sibling options with active=true and attaches photos', async () => {
  const db = createFirestoreMock({
    'serviceCatalog/hairstyles': {
      categoryId: 'beauty',
      categoryName: 'Beauty',
      label: 'Hairstyles',
      active: true,
      approved: true,
      optionApplicationMode: 'per_option',
      options: [
        {
          id: 'knotless_medium',
          title: 'Medium Knotless',
          price: 450,
          autoApproveOptionIds: ['knotless_small', 'box_braids'],
        },
        {
          id: 'knotless_small',
          title: 'Small Knotless',
          price: 550,
        },
        {
          id: 'box_braids',
          title: 'Box Braids',
          price: 400,
        },
      ],
    },
    'helperServices/helper-1_hairstyles__knotless_medium': {
      offeringId: 'helper-1_hairstyles__knotless_medium',
      helperId: 'helper-1',
      serviceId: 'hairstyles',
      categoryId: 'beauty',
      optionId: 'knotless_medium',
      optionTitle: 'Medium Knotless',
      status: 'pending',
      approved: false,
      verified: false,
      active: true,
      photos: [{ id: 'existing_1', uri: 'https://example.com/existing.jpg' }],
    },
    'helperServices/helper-1_hairstyles__knotless_small': {
      offeringId: 'helper-1_hairstyles__knotless_small',
      helperId: 'helper-1',
      serviceId: 'hairstyles',
      categoryId: 'beauty',
      optionId: 'knotless_small',
      optionTitle: 'Small Knotless',
      status: 'pending',
      approved: false,
      verified: false,
      active: false, // Even if previously toggled off or pending, auto-approved sibling defaults to active: true
      photos: [],
    },
    'serviceRequests/req-ver-1': {
      customerId: 'cust-1',
      categoryId: 'beauty',
      serviceIds: ['hairstyles'],
      selectedOptionId: 'knotless_medium',
      selectedOptionTitle: 'Medium Knotless',
      isVerificationJob: true,
      status: 'completed',
      helperAssignment: { helperId: 'helper-1' },
    },
  });

  const customerPhotos = [
    { id: 'vrev_1', uri: 'https://example.com/work-1.jpg', verificationReviewPhoto: true },
  ];

  const result = await finalizeVerificationJobReview({
    db,
    admin: mockAdmin,
    requestId: 'req-ver-1',
    rating: 5,
    comment: 'Super neat braids!',
    uploadedPhotos: customerPhotos,
    nowMs: 1700000000000,
  });

  assert.equal(result.code, 'approved');
  assert.deepEqual(result.approvedOptionLabels, [
    'Hairstyles — Medium Knotless',
    'Hairstyles — Small Knotless',
    'Hairstyles — Box Braids',
  ]);

  const targetOffering = db.documents.get('helperServices/helper-1_hairstyles__knotless_medium');
  assert.equal(targetOffering.status, 'approved');
  assert.equal(targetOffering.approved, true);
  assert.equal(targetOffering.verified, true);
  assert.equal(targetOffering.active, true);
  assert.equal(targetOffering.photos.length, 2);
  assert.equal(targetOffering.approvalSource, 'customer_verification');

  const existingSibling = db.documents.get('helperServices/helper-1_hairstyles__knotless_small');
  assert.equal(existingSibling.status, 'approved');
  assert.equal(existingSibling.approved, true);
  assert.equal(existingSibling.verified, true);
  assert.equal(existingSibling.active, true);
  assert.equal(existingSibling.approvalSource, 'linked_option_auto_approval');
  assert.equal(existingSibling.photos.length, 1);

  // Never-applied sibling option gets created and approved automatically with active: true
  const createdSibling = db.documents.get('helperServices/helper-1_hairstyles__box_braids');
  assert.ok(createdSibling);
  assert.equal(createdSibling.status, 'approved');
  assert.equal(createdSibling.approved, true);
  assert.equal(createdSibling.verified, true);
  assert.equal(createdSibling.active, true);
  assert.equal(createdSibling.optionTitle, 'Box Braids');
  assert.equal(createdSibling.approvalSource, 'linked_option_auto_approval');
  assert.equal(createdSibling.photos.length, 1);

  const reqDoc = db.documents.get('serviceRequests/req-ver-1');
  assert.equal(reqDoc.verificationApprovalStatus, 'approved');
  assert.equal(reqDoc.customerRatedHelper, true);
  assert.equal(reqDoc.verificationReview.rating, 5);

  // Calling again is idempotent
  const replay = await finalizeVerificationJobReview({
    db,
    admin: mockAdmin,
    requestId: 'req-ver-1',
    rating: 5,
    comment: 'Super neat braids!',
    uploadedPhotos: customerPhotos,
    nowMs: 1700000005000,
  });
  assert.equal(replay.code, 'already-reviewed');
});

test('1-3 star verification review saves feedback and photos for admin review without auto-approving', async () => {
  const db = createFirestoreMock({
    'serviceCatalog/hairstyles': {
      categoryId: 'beauty',
      label: 'Hairstyles',
      active: true,
      approved: true,
      optionApplicationMode: 'per_option',
      options: [
        { id: 'knotless_medium', title: 'Medium Knotless', autoApproveOptionIds: ['box_braids'] },
        { id: 'box_braids', title: 'Box Braids' },
      ],
    },
    'helperServices/helper-2_hairstyles__knotless_medium': {
      offeringId: 'helper-2_hairstyles__knotless_medium',
      helperId: 'helper-2',
      serviceId: 'hairstyles',
      categoryId: 'beauty',
      optionId: 'knotless_medium',
      optionTitle: 'Medium Knotless',
      status: 'pending',
      approved: false,
      verified: false,
      active: true,
      photos: [],
    },
    'serviceRequests/req-ver-2': {
      customerId: 'cust-2',
      categoryId: 'beauty',
      serviceIds: ['hairstyles'],
      selectedOptionId: 'knotless_medium',
      isVerificationJob: true,
      status: 'completed',
      helperAssignment: { helperId: 'helper-2' },
    },
  });

  const result = await finalizeVerificationJobReview({
    db,
    admin: mockAdmin,
    requestId: 'req-ver-2',
    rating: 3,
    comment: 'Arrived late and rushed edges.',
    uploadedPhotos: [{ id: 'vrev_2', uri: 'https://example.com/work-2.jpg' }],
    nowMs: 1700000000000,
  });

  assert.equal(result.code, 'needs_admin_review');
  assert.deepEqual(result.approvedOptionLabels, []);

  const targetOffering = db.documents.get('helperServices/helper-2_hairstyles__knotless_medium');
  assert.equal(targetOffering.status, 'pending');
  assert.equal(targetOffering.approved, false);
  assert.equal(targetOffering.verified, false);
  assert.equal(targetOffering.verificationReviewStatus, 'needs_admin_review');
  assert.equal(targetOffering.photos.length, 1);

  assert.equal(db.documents.has('helperServices/helper-2_hairstyles__box_braids'), false);

  const reqDoc = db.documents.get('serviceRequests/req-ver-2');
  assert.equal(reqDoc.verificationApprovalStatus, 'needs_admin_review');
  assert.equal(reqDoc.verificationReview.outcome, 'needs_admin_review');
  assert.equal(reqDoc.verificationReview.rating, 3);
});
