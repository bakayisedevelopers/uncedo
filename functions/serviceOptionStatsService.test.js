'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  attachStatsToFeedItems,
  recordConfirmedBookingStatOnce,
  recordOptionEngagement,
} = require('./serviceOptionStatsService');

function createInMemoryDb() {
  const store = new Map();
  const makeRef = (collection, id) => {
    const key = `${collection}/${id}`;
    return {
      id,
      async get() {
        const data = store.get(key);
        return {
          id,
          exists: Boolean(data),
          data: () => (data ? { ...data } : undefined),
        };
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
        async get() {
          const docs = [];
          for (const [fullKey, data] of store.entries()) {
            if (fullKey.startsWith(`${name}/`)) {
              const id = fullKey.slice(name.length + 1);
              docs.push({ id, exists: true, data: () => ({ ...data }) });
            }
          }
          return { docs };
        },
      };
    },
    async runTransaction(fn) {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
      };
      return fn(tx);
    },
  };
}

test('recordOptionEngagement increments stats and clamps unlike at zero', async () => {
  const db = createInMemoryDb();

  const unlikeZero = await recordOptionEngagement({
    db,
    serviceId: 'cleaning',
    optionId: 'deep_clean',
    action: 'unlike',
  });
  assert.equal(unlikeZero.stats.likes, 0);

  await recordOptionEngagement({ db, serviceId: 'cleaning', optionId: 'deep_clean', action: 'like' });
  await recordOptionEngagement({ db, serviceId: 'cleaning', optionId: 'deep_clean', action: 'like' });
  await recordOptionEngagement({ db, serviceId: 'cleaning', optionId: 'deep_clean', action: 'share' });
  const afterAsk = await recordOptionEngagement({
    db,
    serviceId: 'cleaning',
    optionId: 'deep_clean',
    action: 'ask',
  });

  assert.deepEqual(afterAsk.stats, {
    likes: 2,
    shares: 1,
    asks: 1,
    bookings: 0,
  });

  const afterUnlike = await recordOptionEngagement({
    db,
    serviceId: 'cleaning',
    optionId: 'deep_clean',
    action: 'unlike',
  });
  assert.equal(afterUnlike.stats.likes, 1);
});

test('recordConfirmedBookingStatOnce is strictly idempotent across lifecycle updates', async () => {
  const db = createInMemoryDb();

  const first = await recordConfirmedBookingStatOnce({
    db,
    requestId: 'req_123',
    requestData: {
      status: 'matching',
      serviceIds: ['cleaning'],
      selectedOptionId: 'deep_clean',
    },
  });
  assert.equal(first.counted, true);

  const second = await recordConfirmedBookingStatOnce({
    db,
    requestId: 'req_123',
    requestData: {
      status: 'completed',
      serviceIds: ['cleaning'],
      selectedOptionId: 'deep_clean',
    },
  });
  assert.equal(second.counted, false);
  assert.equal(second.reason, 'already_counted');

  const draft = await recordConfirmedBookingStatOnce({
    db,
    requestId: 'req_draft',
    requestData: {
      status: 'draft',
      serviceIds: ['cleaning'],
      selectedOptionId: 'deep_clean',
    },
  });
  assert.equal(draft.counted, false);

  const statDoc = db.store.get('serviceOptionStats/cleaning__deep_clean');
  assert.equal(statDoc.bookingsCount, 1);
});

test('attachStatsToFeedItems attaches default zeroes and matched stats', () => {
  const statsMap = new Map([
    ['cleaning__deep_clean', { likes: 5, shares: 2, asks: 3, bookings: 4 }],
  ]);
  const items = attachStatsToFeedItems([
    { id: '1', serviceId: 'cleaning', optionId: 'deep_clean' },
    { id: '2', serviceId: 'plumbing', optionId: 'leak' },
  ], statsMap);

  assert.deepEqual(items[0].stats, { likes: 5, shares: 2, asks: 3, bookings: 4 });
  assert.deepEqual(items[1].stats, { likes: 0, shares: 0, asks: 0, bookings: 0 });
});
