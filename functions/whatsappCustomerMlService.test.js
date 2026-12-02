'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getOrInitWhatsAppMlProfile,
  recordWhatsAppMlEvent,
} = require('./whatsappCustomerMlService');

function createMockDb(seed = {}) {
  const store = new Map(Object.entries(seed));
  const filterCollection = (name, field, val) => {
    const docs = [];
    for (const [k, data] of store.entries()) {
      if (k.startsWith(`${name}/`) && data?.[field] === val) {
        docs.push({ id: k.slice(name.length + 1), exists: true, data: () => ({ ...data }) });
      }
    }
    return docs;
  };
  const makeRef = (col, id) => {
    const key = `${col}/${id}`;
    return {
      id,
      async get() {
        const d = store.get(key);
        return { id, exists: Boolean(d), data: () => (d ? { ...d } : undefined) };
      },
      async set(doc, { merge = false } = {}) {
        const prev = merge ? (store.get(key) || {}) : {};
        store.set(key, { ...prev, ...doc });
      },
    };
  };

  return {
    store,
    collection(name) {
      return {
        doc: (id) => makeRef(name, id),
        where: (field, _op, val) => ({
          limit: () => ({
            get: async () => ({ docs: filterCollection(name, field, val) }),
          }),
        }),
      };
    },
    async runTransaction(fn) {
      return fn({
        get: (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
      });
    },
  };
}

test('getOrInitWhatsAppMlProfile lazily backfills completed bookings and abandoned drafts', async () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  const db = createMockDb({
    'serviceRequests/req_1': {
      customerId: 'guest_abc',
      status: 'completed',
      serviceIds: ['cleaning'],
      categoryId: 'cleaning',
      selectedOptionId: 'deep_clean',
      totalAmount: 420,
      createdAtMs: now - (14 * 24 * 60 * 60 * 1000),
      endedAtMs: now - (14 * 24 * 60 * 60 * 1000),
    },
    'serviceRequestDrafts/draft_old': {
      identityId: 'wa_27600000001',
      status: 'collecting',
      serviceId: 'beauty_braids',
      categoryId: 'beauty',
      selectedOptionId: 'knotless',
      updatedAtMs: now - (3 * 60 * 60 * 1000),
      quoteSnapshot: { total: 480 },
    },
  });

  const profile = await getOrInitWhatsAppMlProfile({
    db,
    identityId: 'wa_27600000001',
    identity: { guestPrincipalId: 'guest_abc' },
    nowMs: now,
  });

  assert.ok(profile.serviceScores.cleaning > 0);
  assert.ok(profile.abandonmentByService.beauty_braids);
  assert.ok(db.store.has('whatsappCustomerProfiles/wa_27600000001'));
});

test('recordWhatsAppMlEvent enforces idempotent dedupeKey updates', async () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  const db = createMockDb();

  const first = await recordWhatsAppMlEvent({
    db,
    identityId: 'wa_1',
    nowMs: now,
    dedupeKey: 'confirm_req_99',
    event: {
      type: 'booking_confirmed',
      serviceId: 'plumbing',
      categoryId: 'plumbing',
      priceValue: 300,
    },
  });
  const second = await recordWhatsAppMlEvent({
    db,
    identityId: 'wa_1',
    nowMs: now + 5000,
    dedupeKey: 'confirm_req_99',
    event: {
      type: 'booking_confirmed',
      serviceId: 'plumbing',
      categoryId: 'plumbing',
      priceValue: 300,
    },
  });

  assert.equal(first.totalSignals, 1);
  assert.equal(second.totalSignals, 1);
});
