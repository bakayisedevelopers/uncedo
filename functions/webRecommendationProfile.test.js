'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { parseEvents, syncProfile, includeLinkedWebProfile } = require('./webRecommendationProfile');
const { recordMlInteraction, serviceLifecycle, combineChannelProfiles, scoreCandidateForCustomer } = require('./feedRecommendationEngine');

const DAY = 86400000;
const now = Date.UTC(2026, 11, 12);
const item = { serviceId: 'garden', optionId: 'lawn', categoryId: 'outdoor' };
function database() {
  const docs = new Map();
  function collection(path) {
    return { doc: id => {
      const key = path + '/' + id;
      return { key, collection: name => collection(key + '/' + name),
        get: async () => ({ exists: docs.has(key), data: () => structuredClone(docs.get(key)) }) };
    } };
  }
  return { docs, collection, runTransaction: fn => fn({ get: ref => ref.get(), set: (ref, data) => docs.set(ref.key, structuredClone(data)) }) };
}

test('per-user ranking generalizes completed jobs to related options and learns an individual repeat interval', () => {
  let profile;
  for (const daysAgo of [42, 21]) profile = recordMlInteraction(profile, { ...item, type: 'booking_completed', timestampMs: now - daysAgo * DAY });
  assert.equal(profile.bookingsByService.garden.intervalDays, 21);
  assert.deepEqual(serviceLifecycle(profile, now).repeatDue, ['garden']);
  const sibling = { ...item, optionId: 'hedges' };
  const other = { serviceId: 'plumbing', categoryId: 'repairs' };
  assert.ok(scoreCandidateForCustomer(sibling, profile, { nowMs: now }) > scoreCandidateForCustomer(other, profile, { nowMs: now }));
  const purchased = recordMlInteraction(profile, { ...item, type: 'booking_confirmed', timestampMs: now });
  assert.deepEqual(serviceLifecycle(purchased, now).repeatDue, []);
});

test('web events are allowlisted, idempotent and cannot claim WhatsApp booking outcomes', async () => {
  const db = database();
  const raw = { ...item, id: randomUUID(), type: 'like', message: 'private', timestampMs: now };
  assert.throws(() => parseEvents([{ ...raw, type: 'booking_completed' }], now));
  const batch = parseEvents([raw, raw], now);
  assert.equal(batch[0].message, undefined);
  await syncProfile(db, 'alice', batch, now);
  await syncProfile(db, 'alice', batch, now);
  const profile = db.docs.get('webRecommendationProfiles/alice');
  assert.equal(profile.totalSignals, 1);
  assert.equal(profile.evidence['svc:garden'].pos, 1);
  assert.deepEqual((await syncProfile(db, 'bob', [], now)).profile.evidence, {});
});

test('linked histories compose on read, unlink restores isolated rankings', async () => {
  const db = database();
  const wa = recordMlInteraction(null, { ...item, type: 'booking_completed', timestampMs: now });
  const identity = { linkedFirebaseUid: 'alice', verifiedAt: now };
  db.docs.set('whatsappIdentities/wa1', identity);
  db.docs.set('whatsappCustomerProfiles/wa1', wa);
  db.docs.set('whatsappUserLinks/alice', { identityId: 'wa1', role: 'customer' });
  const events = parseEvents([{ ...item, id: randomUUID(), type: 'share', timestampMs: now }], now);
  const account = await syncProfile(db, 'alice', events, now);
  const chat = await includeLinkedWebProfile(db, 'wa1', identity, wa, now);
  assert.deepEqual(account.profile.evidence, chat.evidence);
  assert.equal(account.profile.totalSignals, 2);
  db.docs.delete('whatsappUserLinks/alice');
  assert.equal((await syncProfile(db, 'alice', [], now)).profile.totalSignals, 1);
  assert.equal((await includeLinkedWebProfile(db, 'wa1', identity, wa, now)).totalSignals, 1);
  assert.deepEqual(combineChannelProfiles(wa, null, now).evidence, wa.evidence);
});

test('legacy guest import is bounded and retrying it does not duplicate interest', async () => {
  const db = database();
  const id = randomUUID();
  const events = parseEvents([{ type: 'guest_preferences', id, serviceScores: { garden: 999 },
    categoryScores: {}, tagWeights: { private: 9 } }], now);
  await syncProfile(db, 'alice', events, now);
  const { profile } = await syncProfile(db, 'alice', events, now);
  assert.equal(profile.serviceScores.garden, 6.5);
  assert.deepEqual(profile.tagWeights, {});
});
