'use strict';

const {
  buildOptionStatKey,
  normalizeVariationStatKey,
  resolveFeedItemVariationKey,
  sanitizeKeySegment,
} = require('./feedRecommendationEngine');

const STATS_COLLECTION = 'serviceOptionStats';
const BOOKING_MARKERS_COLLECTION = 'serviceOptionStatsBookings';

const COUNTABLE_BOOKING_STATUSES = new Set([
  'scheduled_pending',
  'matching',
  'helper_found',
  'busy_helper_confirmation',
  'helper_queued',
  'accepted',
  'driving',
  'en_route',
  'buying_resources',
  'arrived',
  'work_started',
  'completed',
]);

const ACTION_TO_FIELD = {
  like: 'likesCount',
  unlike: 'likesCount',
  share: 'sharesCount',
  ask: 'asksCount',
  book_click: 'bookClicksCount',
  booking: 'bookingsCount',
};

function normalizePublicStats(data = {}) {
  return {
    likes: Math.max(0, Math.round(Number(data?.likesCount ?? data?.likes ?? 0))),
    shares: Math.max(0, Math.round(Number(data?.sharesCount ?? data?.shares ?? 0))),
    asks: Math.max(0, Math.round(Number(data?.asksCount ?? data?.asks ?? 0))),
    bookings: Math.max(0, Math.round(Number(data?.bookingsCount ?? data?.bookings ?? 0))),
  };
}

function normalizeStatsMapEntry(docData = {}) {
  const pub = normalizePublicStats(docData);
  return {
    ...pub,
    bookClicks: Math.max(0, Math.round(Number(docData?.bookClicksCount ?? docData?.bookClicks ?? 0))),
    serviceId: sanitizeKeySegment(docData?.serviceId || '', ''),
    optionId: sanitizeKeySegment(docData?.optionId || 'default', 'default'),
    variationKey: normalizeVariationStatKey(docData?.variationKey || ''),
  };
}

async function fetchServiceOptionStatsMap(db) {
  const statsMap = new Map();
  if (!db || typeof db.collection !== 'function') return statsMap;
  const snapshot = await db.collection(STATS_COLLECTION).get();
  for (const docSnap of (snapshot?.docs || [])) {
    const data = typeof docSnap.data === 'function' ? (docSnap.data() || {}) : {};
    const statKey = String(data.statKey || docSnap.id || '').trim()
      || buildOptionStatKey(data.serviceId, data.optionId, data.variationKey);
    if (!statKey) continue;
    statsMap.set(statKey, normalizeStatsMapEntry(data));
  }
  return statsMap;
}

function attachStatsToFeedItems(items = [], statsMap = new Map()) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const key = buildOptionStatKey(
      item.serviceId,
      item.optionId || 'default',
      resolveFeedItemVariationKey(item),
    );
    const statEntry = key ? statsMap.get(key) : null;
    return {
      ...item,
      stats: statEntry
        ? {
            likes: statEntry.likes,
            shares: statEntry.shares,
            asks: statEntry.asks,
            bookings: statEntry.bookings,
          }
        : { likes: 0, shares: 0, asks: 0, bookings: 0 },
    };
  });
}

async function recordOptionEngagement({
  db,
  admin = null,
  serviceId = '',
  optionId = 'default',
  variationKey = '',
  feedItemId = '',
  action = '',
  nowMs = Date.now(),
} = {}) {
  const cleanAction = String(action || '').trim().toLowerCase();
  const targetField = ACTION_TO_FIELD[cleanAction];
  const resolvedVariation = resolveFeedItemVariationKey({
    serviceId,
    optionId,
    variationKey,
    id: feedItemId,
  });
  const statKey = buildOptionStatKey(serviceId, optionId || 'default', resolvedVariation);
  if (!targetField || !statKey) {
    return { updated: false, statKey: statKey || '', stats: normalizePublicStats({}) };
  }

  const cleanSvc = sanitizeKeySegment(serviceId, '');
  const cleanOpt = sanitizeKeySegment(optionId, 'default');

  if (!db || typeof db.collection !== 'function') {
    return { updated: false, statKey, stats: normalizePublicStats({}) };
  }

  const docRef = db.collection(STATS_COLLECTION).doc(statKey);
  const delta = cleanAction === 'unlike' ? -1 : 1;

  if (typeof db.runTransaction === 'function') {
    const updatedStats = await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(docRef);
      const existing = snap?.exists ? (snap.data() || {}) : {};
      const currentVal = Math.max(0, Math.round(Number(existing[targetField] || 0)));
      const nextVal = Math.max(0, currentVal + delta);

      const nextDoc = {
        statKey,
        serviceId: cleanSvc,
        optionId: cleanOpt,
        ...(resolvedVariation ? { variationKey: resolvedVariation } : {}),
        likesCount: Math.max(0, Math.round(Number(existing.likesCount || 0))),
        sharesCount: Math.max(0, Math.round(Number(existing.sharesCount || 0))),
        asksCount: Math.max(0, Math.round(Number(existing.asksCount || 0))),
        bookingsCount: Math.max(0, Math.round(Number(existing.bookingsCount || 0))),
        bookClicksCount: Math.max(0, Math.round(Number(existing.bookClicksCount || 0))),
        [targetField]: nextVal,
        updatedAtMs: nowMs,
        ...(admin?.firestore?.FieldValue?.serverTimestamp
          ? { updatedAt: admin.firestore.FieldValue.serverTimestamp() }
          : {}),
      };
      transaction.set(docRef, nextDoc, { merge: true });
      return normalizePublicStats(nextDoc);
    });

    return { updated: true, statKey, stats: updatedStats };
  }

  const snap = await docRef.get();
  const existing = snap?.exists ? (snap.data() || {}) : {};
  const nextVal = Math.max(0, Math.round(Number(existing[targetField] || 0)) + delta);
  const nextDoc = {
    statKey,
    serviceId: cleanSvc,
    optionId: cleanOpt,
    ...(resolvedVariation ? { variationKey: resolvedVariation } : {}),
    likesCount: Math.max(0, Math.round(Number(existing.likesCount || 0))),
    sharesCount: Math.max(0, Math.round(Number(existing.sharesCount || 0))),
    asksCount: Math.max(0, Math.round(Number(existing.asksCount || 0))),
    bookingsCount: Math.max(0, Math.round(Number(existing.bookingsCount || 0))),
    bookClicksCount: Math.max(0, Math.round(Number(existing.bookClicksCount || 0))),
    [targetField]: nextVal,
    updatedAtMs: nowMs,
  };
  await docRef.set(nextDoc, { merge: true });
  return { updated: true, statKey, stats: normalizePublicStats(nextDoc) };
}

function extractBookingStatTargets(requestData = {}) {
  const payload = requestData?.requestPayload && typeof requestData.requestPayload === 'object'
    ? requestData.requestPayload
    : {};
  const rawIds = [
    ...(Array.isArray(requestData.serviceIds) ? requestData.serviceIds : []),
    ...(Array.isArray(payload.serviceIds) ? payload.serviceIds : []),
    requestData.selectedPackageId,
    payload.selectedPackageId,
    requestData.serviceId,
    payload.serviceId,
  ];
  const serviceIds = [...new Set(
    rawIds.map((id) => sanitizeKeySegment(id, '')).filter(Boolean),
  )];
  const optionId = sanitizeKeySegment(
    requestData.selectedOptionId || payload.selectedOptionId || 'default',
    'default',
  );
  const variationKey = normalizeVariationStatKey(
    requestData.variationKey
      || payload.variationKey
      || requestData.webFeedQuoteLock?.variationKey
      || '',
  );
  return serviceIds.slice(0, 5).map((svcId) => ({
    serviceId: svcId,
    optionId,
    variationKey,
    statKey: buildOptionStatKey(svcId, optionId, variationKey),
  }));
}

async function recordConfirmedBookingStatOnce({
  db,
  admin = null,
  requestId = '',
  requestData = {},
  nowMs = Date.now(),
} = {}) {
  const cleanReqId = String(requestId || '').trim();
  const status = String(requestData?.status || '').trim().toLowerCase();
  if (!db || !cleanReqId || !COUNTABLE_BOOKING_STATUSES.has(status)) {
    return { counted: false, reason: 'not_eligible' };
  }

  const targets = extractBookingStatTargets(requestData);
  if (!targets.length) {
    return { counted: false, reason: 'no_target_service' };
  }

  const markerRef = db.collection(BOOKING_MARKERS_COLLECTION).doc(cleanReqId);
  if (typeof db.runTransaction === 'function') {
    return db.runTransaction(async (transaction) => {
      const markerSnap = await transaction.get(markerRef);
      if (markerSnap?.exists) {
        return { counted: false, reason: 'already_counted' };
      }

      const targetSnaps = await Promise.all(
        targets.map((target) => transaction.get(db.collection(STATS_COLLECTION).doc(target.statKey))),
      );

      transaction.set(markerRef, {
        requestId: cleanReqId,
        status,
        statKeys: targets.map((t) => t.statKey),
        countedAtMs: nowMs,
        ...(admin?.firestore?.FieldValue?.serverTimestamp
          ? { countedAt: admin.firestore.FieldValue.serverTimestamp() }
          : {}),
      });

      targets.forEach((target, idx) => {
        const snap = targetSnaps[idx];
        const existing = snap?.exists ? (snap.data() || {}) : {};
        const docRef = db.collection(STATS_COLLECTION).doc(target.statKey);
        transaction.set(docRef, {
          statKey: target.statKey,
          serviceId: target.serviceId,
          optionId: target.optionId,
          ...(target.variationKey ? { variationKey: target.variationKey } : {}),
          bookingsCount: Math.max(0, Math.round(Number(existing.bookingsCount || 0))) + 1,
          updatedAtMs: nowMs,
          ...(admin?.firestore?.FieldValue?.serverTimestamp
            ? { updatedAt: admin.firestore.FieldValue.serverTimestamp() }
            : {}),
        }, { merge: true });
      });

      return { counted: true, statKeys: targets.map((t) => t.statKey) };
    });
  }

  return { counted: false, reason: 'transaction_unavailable' };
}

module.exports = {
  BOOKING_MARKERS_COLLECTION,
  COUNTABLE_BOOKING_STATUSES,
  STATS_COLLECTION,
  attachStatsToFeedItems,
  extractBookingStatTargets,
  fetchServiceOptionStatsMap,
  normalizePublicStats,
  recordConfirmedBookingStatOnce,
  recordOptionEngagement,
};
