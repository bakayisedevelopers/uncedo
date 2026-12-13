'use strict';

const {
  createEmptyMlProfile,
  normalizeMlProfile,
  recordMlInteraction,
  sanitizeKeySegment,
} = require('./feedRecommendationEngine');

const { includeLinkedWebProfile } = require('./webRecommendationProfile');

const PROFILE_COLLECTION = 'whatsappCustomerProfiles';
const STALE_DRAFT_MS = 25 * 60 * 1000;

function extractMillis(value) {
  if (!value) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.seconds === 'number') return value.seconds * 1000;
  return 0;
}

function resolveRequestServiceMeta(request = {}) {
  const payload = request.requestPayload && typeof request.requestPayload === 'object'
    ? request.requestPayload
    : {};
  const serviceId = sanitizeKeySegment(
    request.selectedPackageId
      || payload.selectedPackageId
      || (Array.isArray(request.serviceIds) ? request.serviceIds[0] : '')
      || (Array.isArray(payload.serviceIds) ? payload.serviceIds[0] : '')
      || request.serviceId
      || '',
    '',
  );
  const categoryId = sanitizeKeySegment(request.categoryId || payload.categoryId || '', '');
  const optionId = sanitizeKeySegment(request.selectedOptionId || payload.selectedOptionId || '', '');
  const total = Number(
    request.totalAmount
      ?? request.pricingSnapshot?.totalAmount
      ?? request.pricingSnapshot?.total
      ?? request.quoteSnapshot?.total
      ?? 0,
  );
  const title = String(
    request.selectedOptionTitle
      || payload.selectedOptionTitle
      || serviceId
      || '',
  ).trim();
  return { serviceId, categoryId, optionId, priceValue: Number.isFinite(total) ? total : 0, title };
}

async function bootstrapWhatsAppMlProfile({
  db,
  identityId = '',
  identity = {},
  nowMs = Date.now(),
} = {}) {
  let profile = createEmptyMlProfile(nowMs);
  if (!db || !identityId) return profile;

  const principalIds = [...new Set([
    String(identity?.linkedFirebaseUid || '').trim(),
    String(identity?.guestPrincipalId || '').trim(),
  ].filter(Boolean))].slice(0, 4);

  const historyEvents = [];

  if (principalIds.length) {
    const reqSnapshots = await Promise.all(
      principalIds.map((pid) => db.collection('serviceRequests')
        .where('customerId', '==', pid)
        .limit(20)
        .get()
        .catch(() => ({ docs: [] }))),
    );
    const seenReq = new Set();
    for (const snap of reqSnapshots) {
      for (const docSnap of (snap?.docs || [])) {
        if (!docSnap?.id || seenReq.has(docSnap.id)) continue;
        seenReq.add(docSnap.id);
        const req = docSnap.data() || {};
        const status = String(req.status || '').trim().toLowerCase();
        const meta = resolveRequestServiceMeta(req);
        if (!meta.serviceId) continue;

        const createdMs = extractMillis(req.createdAt) || Number(req.createdAtMs || 0) || nowMs;
        const endedMs = extractMillis(req.endedAt) || Number(req.endedAtMs || req.canceledAtMs || 0) || createdMs;

        if (status === 'completed') {
          historyEvents.push({
            type: 'booking_completed',
            ...meta,
            timestampMs: endedMs,
            dedupeKey: `boot_req_done_${docSnap.id}`,
          });
        } else if (status === 'canceled' || status === 'cancelled') {
          historyEvents.push({
            type: 'booking_canceled',
            ...meta,
            timestampMs: endedMs,
            dedupeKey: `boot_req_cancel_${docSnap.id}`,
          });
        } else if (status === 'draft' || status === 'collecting_details' || status === 'expired') {
          if ((nowMs - createdMs) > STALE_DRAFT_MS || status === 'expired') {
            historyEvents.push({
              type: 'draft_abandoned',
              ...meta,
              timestampMs: createdMs,
              dedupeKey: `boot_req_abandoned_${docSnap.id}`,
            });
          }
        } else {
          historyEvents.push({
            type: 'booking_confirmed',
            ...meta,
            timestampMs: createdMs,
            dedupeKey: `boot_req_confirmed_${docSnap.id}`,
          });
        }
      }
    }
  }

  const draftSnap = await db.collection('serviceRequestDrafts')
    .where('identityId', '==', identityId)
    .limit(15)
    .get()
    .catch(() => ({ docs: [] }));
  for (const docSnap of (draftSnap?.docs || [])) {
    const draft = docSnap.data() || {};
    const status = String(draft.status || '').trim().toLowerCase();
    const serviceId = sanitizeKeySegment(draft.serviceId || '', '');
    if (!serviceId) continue;
    const updatedMs = extractMillis(draft.updatedAt) || Number(draft.updatedAtMs || 0) || nowMs;
    const quoteTotal = Number(draft.quoteSnapshot?.total || 0);
    if (status === 'abandoned' || status === 'expired' || ((status === 'collecting' || status === 'quoted') && (nowMs - updatedMs) > STALE_DRAFT_MS)) {
      historyEvents.push({
        type: 'draft_abandoned',
        serviceId,
        categoryId: sanitizeKeySegment(draft.categoryId || '', ''),
        optionId: sanitizeKeySegment(draft.selectedOptionId || '', ''),
        priceValue: Number.isFinite(quoteTotal) ? quoteTotal : 0,
        title: String(draft.selectedOptionTitle || serviceId),
        timestampMs: updatedMs,
        dedupeKey: `boot_draft_abandoned_${docSnap.id}`,
      });
    }
  }

  historyEvents.sort((a, b) => a.timestampMs - b.timestampMs);
  for (const ev of historyEvents) {
    profile = recordMlInteraction(profile, ev);
  }
  return normalizeMlProfile(profile, nowMs);
}

async function getOrInitWhatsAppMlProfile({
  db,
  admin = null,
  identityId = '',
  identity = {},
  nowMs = Date.now(),
} = {}) {
  const cleanId = String(identityId || '').trim();
  if (!db || !cleanId || typeof db.collection !== 'function') {
    return createEmptyMlProfile(nowMs);
  }

  const profileRef = db.collection(PROFILE_COLLECTION).doc(cleanId);
  const snap = await profileRef.get().catch(() => null);
  if (snap?.exists) {
    return includeLinkedWebProfile(db, cleanId, identity, normalizeMlProfile(snap.data(), nowMs), nowMs);
  }

  const bootstrapped = await bootstrapWhatsAppMlProfile({
    db,
    identityId: cleanId,
    identity,
    nowMs,
  });

  const profile = await db.runTransaction(async transaction => {
    const existing = await transaction.get(profileRef);
    if (existing.exists) return normalizeMlProfile(existing.data(), nowMs);
    transaction.set(profileRef, { ...bootstrapped, identityId: cleanId, bootstrappedAtMs: nowMs });
    return bootstrapped;
  });
  return includeLinkedWebProfile(db, cleanId, identity, profile, nowMs);
}

async function recordWhatsAppMlEvent({
  db,
  admin = null,
  identityId = '',
  event = {},
  nowMs = Date.now(),
  dedupeKey = '',
} = {}) {
  const cleanId = String(identityId || '').trim();
  if (!db || !cleanId || typeof db.collection !== 'function') {
    return null;
  }

  const profileRef = db.collection(PROFILE_COLLECTION).doc(cleanId);
  const fullEvent = {
    ...event,
    timestampMs: Number(event.timestampMs || nowMs) || nowMs,
    ...(dedupeKey ? { dedupeKey } : {}),
  };

  if (typeof db.runTransaction === 'function') {
    return db.runTransaction(async (transaction) => {
      const snap = await transaction.get(profileRef);
      const existing = snap?.exists ? (snap.data() || {}) : createEmptyMlProfile(nowMs);
      const next = recordMlInteraction(existing, fullEvent);
      transaction.set(profileRef, {
        ...next,
        identityId: cleanId,
        ...(admin?.firestore?.FieldValue?.serverTimestamp
          ? { updatedAt: admin.firestore.FieldValue.serverTimestamp() }
          : {}),
      });
      return next;
    });
  }

  const snap = await profileRef.get();
  const existing = snap?.exists ? (snap.data() || {}) : createEmptyMlProfile(nowMs);
  const next = recordMlInteraction(existing, fullEvent);
  await profileRef.set({
    ...next,
    identityId: cleanId,
  });
  return next;
}

module.exports = {
  PROFILE_COLLECTION,
  STALE_DRAFT_MS,
  bootstrapWhatsAppMlProfile,
  getOrInitWhatsAppMlProfile,
  recordWhatsAppMlEvent,
  resolveRequestServiceMeta,
};
