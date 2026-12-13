'use strict';

const { recordMlInteraction, combineChannelProfiles, serviceLifecycle } = require('./feedRecommendationEngine');

const WEB_PROFILES = 'webRecommendationProfiles';
const WEB_TYPES = new Set(['impression', 'dwell', 'search', 'like', 'unlike', 'share', 'ask', 'book_click']);
const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,100}$/i.test(value) &&
  !Object.hasOwn(Object.prototype, value.toLowerCase()) ? value.toLowerCase() : '';

function parseEvents(events, now) {
  if (!Array.isArray(events) || events.length > 24) throw new TypeError('Invalid recommendation batch.');
  return events.map(raw => {
    if (typeof raw?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(raw.id)) {
      throw new TypeError('Invalid service event ID.');
    }
    if (raw.type === 'guest_preferences') {
      const safeScores = (scores, limit) => Object.fromEntries(Object.entries(scores || {})
        .filter(([key, value]) => validId(key) && Number.isFinite(value))
        .slice(0, limit).map(([key, value]) => [key, Math.max(-10, Math.min(10, value))]));
      return { id: raw.id, type: 'web_transfer', timestampMs: now,
        webAffinities: { serviceScores: safeScores(raw.serviceScores, 8), categoryScores: safeScores(raw.categoryScores, 6) } };
    }
    if (!WEB_TYPES.has(raw.type) || !validId(raw.serviceId)) {
      throw new TypeError('Invalid service event.');
    }
    return {
      id: raw.id, serviceId: validId(raw.serviceId), type: raw.type,
      categoryId: validId(raw.categoryId), optionId: validId(raw.optionId),
      variationKey: validId(raw.variationKey),
      choiceTokens: Array.isArray(raw.choiceTokens) ? raw.choiceTokens.slice(0, 12)
        .filter(token => typeof token === 'string' && /^[a-f0-9]{8}$/.test(token)) : [],
      priceValue: Math.min(100000, Math.max(0, Number(raw.priceValue) || 0)),
      dwellMs: Math.min(60000, Math.max(0, Number(raw.dwellMs) || 0)),
      timestampMs: Math.min(now, Math.max(now - 30 * 86400000, Number(raw.timestampMs) || now)),
    };
  });
}

async function syncProfile(db, uid, events, now = Date.now()) {
  const web = db.collection(WEB_PROFILES).doc(uid);
  const linkRef = db.collection('whatsappUserLinks').doc(uid);
  return db.runTransaction(async tx => {
    const [snapshot, link, ...receipts] = await Promise.all([
      tx.get(web), tx.get(linkRef), ...events.map(e => tx.get(web.collection('webPreferenceReceipts').doc(e.id))),
    ]);
    const identityId = link.data()?.identityId;
    let whatsapp = null;
    if (link.data()?.role === 'customer' && identityId) {
      const identity = await tx.get(db.collection('whatsappIdentities').doc(identityId));
      if (identity.data()?.linkedFirebaseUid === uid && identity.data()?.verifiedAt) {
        whatsapp = (await tx.get(db.collection('whatsappCustomerProfiles').doc(identityId))).data();
      }
    }
    let profile = snapshot.data() || null;
    const seen = new Set();
    events.forEach((event, index) => {
      if (receipts[index].exists || seen.has(event.id)) return;
      seen.add(event.id);
      profile = recordMlInteraction(profile, { ...event, timestampMs: Math.max(event.timestampMs, profile?.updatedAtMs || 0) });
      tx.set(web.collection('webPreferenceReceipts').doc(event.id), { expiresAt: new Date(now + 35 * 86400000) });
    });
    if (seen.size) tx.set(web, profile);
    const combined = combineChannelProfiles(whatsapp, profile, now);
    // Only numeric preferences and service identifiers leave the backend.
    combined.recentEventKeys = [];
    combined.tagWeights = {};
    for (const history of [combined.bookingsByService, combined.abandonmentByService]) {
      for (const value of Object.values(history)) value.lastLabel = '';
    }
    return { profile: combined, lifecycle: serviceLifecycle(combined, now) };
  });
}

async function includeLinkedWebProfile(db, identityId, identity, whatsapp, now) {
  const uid = identity?.linkedFirebaseUid;
  if (!uid || !identity.verifiedAt) return whatsapp;
  const link = await db.collection('whatsappUserLinks').doc(uid).get();
  if (link.data()?.identityId !== identityId || link.data()?.role !== 'customer') return whatsapp;
  const web = await db.collection(WEB_PROFILES).doc(uid).get();
  return combineChannelProfiles(whatsapp, web.data(), now);
}

module.exports = { parseEvents, syncProfile, includeLinkedWebProfile };
