'use strict';

const HALF_LIFE_DAYS = 21;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SAST_OFFSET_MS = 2 * HOUR_MS;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'service', 'services', 'option', 'options',
  'from', 'quote', 'whatsapp', 'your', 'uncedo', 'book', 'now', 'per', 'include',
  'includes', 'general', 'home', 'care', 'available', 'live',
]);

const SIGNAL_WEIGHTS = {
  booking_completed: { service: 5.0, category: 2.8, option: 3.6, tag: 1.5, context: 1.6 },
  booking_confirmed: { service: 3.8, category: 2.1, option: 2.6, tag: 1.2, context: 1.2 },
  draft_started: { service: 2.0, category: 1.2, option: 1.7, tag: 0.7, context: 0.6 },
  book_click: { service: 2.2, category: 1.3, option: 1.9, tag: 0.8, context: 0.7 },
  share: { service: 2.3, category: 1.3, option: 2.5, tag: 0.8, context: 0.8 },
  ask: { service: 1.8, category: 1.0, option: 1.7, tag: 0.7, context: 0.5 },
  like: { service: 1.7, category: 1.0, option: 2.2, tag: 0.7, context: 0.6 },
  unlike: { service: -1.3, category: -0.7, option: -1.8, tag: -0.4, context: -0.3 },
  draft_abandoned: { service: 1.4, category: 0.9, option: 0.6, tag: 0.5, context: 0.4 },
  booking_canceled: { service: -1.1, category: -0.5, option: -0.9, tag: -0.3, context: -0.2 },
  search: { service: 1.1, category: 0.6, option: 0.4, tag: 1.1, context: 0.3 },
};

function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.max(min, Math.min(max, num));
}

function normalizeToken(value = '') {
  return String(value || '').trim().toLowerCase();
}

function sanitizeKeySegment(value = '', fallback = 'default') {
  const cleaned = normalizeToken(value)
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function normalizeVariationStatKey(variationKey = '') {
  const cleaned = sanitizeKeySegment(variationKey, '');
  if (!cleaned || cleaned === 'base' || cleaned === 'default') return '';
  return cleaned;
}

function buildOptionStatKey(serviceId = '', optionId = '', variationKey = '') {
  const svc = sanitizeKeySegment(serviceId, '');
  if (!svc) return '';
  const opt = sanitizeKeySegment(optionId, 'default');
  const varSeg = normalizeVariationStatKey(variationKey);
  return varSeg ? `${svc}__${opt}__${varSeg}` : `${svc}__${opt}`;
}

function resolveFeedItemVariationKey(item = null) {
  if (!item || typeof item !== 'object') return '';
  const rawVar = String(item.variationKey || '').trim().toLowerCase();
  if (rawVar === 'base' || rawVar === 'default') return '';
  const explicit = normalizeVariationStatKey(rawVar);
  if (explicit) return explicit;
  const id = String(item.id || item.feedItemId || '').trim().toLowerCase();
  const svc = sanitizeKeySegment(item.serviceId || '', '');
  const opt = sanitizeKeySegment(item.optionId || '', '');
  if (id && svc && opt) {
    const prefix = `${svc}__${opt}__`;
    if (id.startsWith(prefix)) {
      return normalizeVariationStatKey(id.slice(prefix.length));
    }
  }
  return '';
}

function extractTokens(text = '') {
  return [...new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3 && !STOPWORDS.has(token)),
  )].slice(0, 14);
}

function getSouthAfricanContext(nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  // South Africa Standard Time (SAST) is permanently UTC+2 (no daylight saving changes).
  const sastDate = new Date(safeNow + SAST_OFFSET_MS);
  const month = sastDate.getUTCMonth() + 1;
  const day = sastDate.getUTCDate();
  const hour = sastDate.getUTCHours();
  const weekday = sastDate.getUTCDay();

  let season = 'spring';
  if (month === 12 || month === 1 || month === 2) season = 'summer';
  else if (month >= 3 && month <= 5) season = 'autumn';
  else if (month >= 6 && month <= 8) season = 'winter';

  let paydayPhase = 'mid_month_tight';
  if (day >= 25 || day <= 5) paydayPhase = 'payday_window';
  else if (day >= 14 && day <= 17) paydayPhase = 'mid_month_pay';

  let dayPart = 'night';
  if (hour >= 5 && hour < 12) dayPart = 'morning';
  else if (hour >= 12 && hour < 17) dayPart = 'afternoon';
  else if (hour >= 17 && hour < 22) dayPart = 'evening';

  return {
    nowMs: safeNow,
    month,
    day,
    hour,
    weekday,
    isWeekend: weekday === 0 || weekday === 6,
    season,
    paydayPhase,
    dayPart,
  };
}

function createEmptyMlProfile(nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  return {
    version: 1,
    createdAtMs: safeNow,
    updatedAtMs: safeNow,
    totalSignals: 0,
    categoryScores: {},
    serviceScores: {},
    optionScores: {},
    tagWeights: {},
    seasonCategoryScores: {},
    paydayCategoryScores: {},
    paydayServiceScores: {},
    pricePreference: {
      ema: 0,
      count: 0,
    },
    abandonmentByService: {},
    bookingsByService: {},
    itemEngagement: {},
    recentEventKeys: [],
  };
}

function pruneScoreMap(map = {}, limit = 60, minMagnitude = 0.03) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const entries = Object.entries(map)
    .map(([key, val]) => [String(key || '').trim(), Math.round(Number(val || 0) * 1000) / 1000])
    .filter(([key, val]) => key && Number.isFinite(val) && Math.abs(val) >= minMagnitude)
    .sort((left, right) => Math.abs(right[1]) - Math.abs(left[1]))
    .slice(0, limit);
  return Object.fromEntries(entries);
}

function normalizeNestedScoreMap(nested = {}, outerLimit = 6, innerLimit = 25) {
  if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return {};
  const out = {};
  for (const [bucket, inner] of Object.entries(nested).slice(0, outerLimit)) {
    const cleanBucket = sanitizeKeySegment(bucket, '');
    if (!cleanBucket) continue;
    const pruned = pruneScoreMap(inner, innerLimit, 0.03);
    if (Object.keys(pruned).length) {
      out[cleanBucket] = pruned;
    }
  }
  return out;
}

function normalizeMlProfile(raw = null, nowMs = Date.now()) {
  const base = createEmptyMlProfile(nowMs);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const abandonments = {};
  if (raw.abandonmentByService && typeof raw.abandonmentByService === 'object') {
    for (const [svcKey, entry] of Object.entries(raw.abandonmentByService).slice(0, 30)) {
      const cleanSvc = sanitizeKeySegment(svcKey, '');
      if (!cleanSvc || !entry || typeof entry !== 'object') continue;
      const lastAtMs = Number(entry.lastAtMs || 0);
      const count = Math.max(0, Math.round(Number(entry.count || 0)));
      if (!count && !lastAtMs) continue;
      abandonments[cleanSvc] = {
        count,
        lastAtMs,
        lastOptionId: sanitizeKeySegment(entry.lastOptionId || '', ''),
        lastPriceValue: Math.max(0, Math.round(Number(entry.lastPriceValue || 0))),
        lastLabel: String(entry.lastLabel || '').slice(0, 120),
        pendingConversion: entry.pendingConversion === true,
      };
    }
  }

  const bookings = {};
  if (raw.bookingsByService && typeof raw.bookingsByService === 'object') {
    for (const [svcKey, entry] of Object.entries(raw.bookingsByService).slice(0, 40)) {
      const cleanSvc = sanitizeKeySegment(svcKey, '');
      if (!cleanSvc || !entry || typeof entry !== 'object') continue;
      bookings[cleanSvc] = {
        count: Math.max(0, Math.round(Number(entry.count || 0))),
        completedCount: Math.max(0, Math.round(Number(entry.completedCount || 0))),
        lastBookedAtMs: Math.max(0, Number(entry.lastBookedAtMs || 0)),
        lastCompletedAtMs: Math.max(0, Number(entry.lastCompletedAtMs || 0)),
        lastCanceledAtMs: Math.max(0, Number(entry.lastCanceledAtMs || 0)),
        lastOptionId: sanitizeKeySegment(entry.lastOptionId || '', ''),
        lastLabel: String(entry.lastLabel || '').slice(0, 120),
      };
    }
  }

  const engagement = {};
  if (raw.itemEngagement && typeof raw.itemEngagement === 'object') {
    for (const [key, entry] of Object.entries(raw.itemEngagement).slice(0, 80)) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey || !entry || typeof entry !== 'object') continue;
      engagement[cleanKey] = {
        lastSeenAtMs: Math.max(0, Number(entry.lastSeenAtMs || 0)),
        skipCount: Math.max(0, Math.round(Number(entry.skipCount || 0))),
        engagedCount: Math.max(0, Math.round(Number(entry.engagedCount || 0))),
        totalDwellMs: Math.max(0, Math.round(Number(entry.totalDwellMs || 0))),
      };
    }
  }

  const ema = Number(raw.pricePreference?.ema || 0);
  const count = Math.max(0, Math.round(Number(raw.pricePreference?.count || 0)));

  return {
    version: 1,
    createdAtMs: Number(raw.createdAtMs || nowMs) || nowMs,
    updatedAtMs: Number(raw.updatedAtMs || nowMs) || nowMs,
    totalSignals: Math.max(0, Math.round(Number(raw.totalSignals || 0))),
    categoryScores: pruneScoreMap(raw.categoryScores, 30),
    serviceScores: pruneScoreMap(raw.serviceScores, 50),
    optionScores: pruneScoreMap(raw.optionScores, 80),
    tagWeights: pruneScoreMap(raw.tagWeights, 90),
    seasonCategoryScores: normalizeNestedScoreMap(raw.seasonCategoryScores, 4, 25),
    paydayCategoryScores: normalizeNestedScoreMap(raw.paydayCategoryScores, 4, 25),
    paydayServiceScores: normalizeNestedScoreMap(raw.paydayServiceScores, 4, 40),
    pricePreference: {
      ema: Number.isFinite(ema) && ema > 0 ? Math.round(ema * 100) / 100 : 0,
      count,
    },
    abandonmentByService: abandonments,
    bookingsByService: bookings,
    itemEngagement: engagement,
    recentEventKeys: Array.isArray(raw.recentEventKeys)
      ? raw.recentEventKeys.map((k) => String(k || '').trim()).filter(Boolean).slice(-40)
      : [],
  };
}

function decayScoreMap(map = {}, decayFactor = 1) {
  if (!map || typeof map !== 'object') return {};
  if (decayFactor >= 0.999) return { ...map };
  const next = {};
  for (const [key, val] of Object.entries(map)) {
    const decayed = Number(val || 0) * decayFactor;
    if (Math.abs(decayed) >= 0.03) {
      next[key] = Math.round(decayed * 1000) / 1000;
    }
  }
  return next;
}

function addScore(map, key, delta, min = -20, max = 35) {
  if (!key || !Number.isFinite(delta) || delta === 0) return;
  const current = Number(map[key] || 0);
  map[key] = clamp(Math.round((current + delta) * 1000) / 1000, min, max);
}

function applyProfileDecay(profile, nowMs = Date.now()) {
  const prevMs = Number(profile.updatedAtMs || nowMs);
  const elapsedMs = Math.max(0, Number(nowMs) - prevMs);
  const elapsedDays = elapsedMs / DAY_MS;
  if (elapsedDays < 0.05) return profile;

  const decayFactor = Math.pow(0.5, elapsedDays / HALF_LIFE_DAYS);
  const seasonCategoryScores = {};
  for (const [season, inner] of Object.entries(profile.seasonCategoryScores || {})) {
    const decayed = decayScoreMap(inner, Math.pow(0.5, elapsedDays / 60));
    if (Object.keys(decayed).length) seasonCategoryScores[season] = decayed;
  }
  const paydayCategoryScores = {};
  for (const [phase, inner] of Object.entries(profile.paydayCategoryScores || {})) {
    const decayed = decayScoreMap(inner, Math.pow(0.5, elapsedDays / 45));
    if (Object.keys(decayed).length) paydayCategoryScores[phase] = decayed;
  }
  const paydayServiceScores = {};
  for (const [phase, inner] of Object.entries(profile.paydayServiceScores || {})) {
    const decayed = decayScoreMap(inner, Math.pow(0.5, elapsedDays / 45));
    if (Object.keys(decayed).length) paydayServiceScores[phase] = decayed;
  }

  return {
    ...profile,
    updatedAtMs: nowMs,
    categoryScores: decayScoreMap(profile.categoryScores, decayFactor),
    serviceScores: decayScoreMap(profile.serviceScores, decayFactor),
    optionScores: decayScoreMap(profile.optionScores, decayFactor),
    tagWeights: decayScoreMap(profile.tagWeights, decayFactor),
    seasonCategoryScores,
    paydayCategoryScores,
    paydayServiceScores,
  };
}

function updatePricePreference(pricePreference = { ema: 0, count: 0 }, observedPrice = 0, weight = 0.35) {
  const numeric = Number(observedPrice || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return pricePreference;
  const count = Number(pricePreference?.count || 0);
  const prevEma = Number(pricePreference?.ema || 0);
  if (!count || prevEma <= 0) {
    return { ema: Math.round(numeric), count: 1 };
  }
  const nextEma = (prevEma * (1 - weight)) + (numeric * weight);
  return {
    ema: Math.round(nextEma),
    count: count + 1,
  };
}

function recordMlInteraction(rawProfile, event = {}) {
  const nowMs = Number(event.timestampMs || event.nowMs || Date.now()) || Date.now();
  let profile = normalizeMlProfile(rawProfile, nowMs);

  const dedupeKey = String(event.dedupeKey || '').trim();
  if (dedupeKey && profile.recentEventKeys.includes(dedupeKey)) {
    return profile;
  }

  profile = applyProfileDecay(profile, nowMs);
  const type = normalizeToken(event.type || event.action || '');
  const serviceId = sanitizeKeySegment(event.serviceId || '', '');
  const optionId = sanitizeKeySegment(event.optionId || '', '');
  const categoryId = sanitizeKeySegment(event.categoryId || '', '');
  const variationKey = resolveFeedItemVariationKey(event);
  const optionKey = serviceId ? buildOptionStatKey(serviceId, optionId || 'default', variationKey) : '';
  const priceValue = Number(event.priceValue || event.quotedTotal || 0);
  const label = String(event.title || event.serviceLabel || event.label || '').trim().slice(0, 120);
  const saContext = getSouthAfricanContext(nowMs);

  if (dedupeKey) {
    profile.recentEventKeys = [...profile.recentEventKeys, dedupeKey].slice(-40);
  }

  if (type === 'web_transfer' && event.webAffinities && typeof event.webAffinities === 'object') {
    const wa = event.webAffinities;
    if (wa.categoryScores && typeof wa.categoryScores === 'object') {
      for (const [k, v] of Object.entries(wa.categoryScores)) {
        addScore(profile.categoryScores, sanitizeKeySegment(k, ''), Number(v || 0) * 0.65);
      }
    }
    if (wa.serviceScores && typeof wa.serviceScores === 'object') {
      for (const [k, v] of Object.entries(wa.serviceScores)) {
        addScore(profile.serviceScores, sanitizeKeySegment(k, ''), Number(v || 0) * 0.65);
      }
    }
    if (wa.tagWeights && typeof wa.tagWeights === 'object') {
      for (const [k, v] of Object.entries(wa.tagWeights)) {
        addScore(profile.tagWeights, normalizeToken(k), Number(v || 0) * 0.6);
      }
    }
    if (Number(wa.priceEma || 0) > 0) {
      profile.pricePreference = updatePricePreference(profile.pricePreference, Number(wa.priceEma), 0.4);
    }
    profile.updatedAtMs = nowMs;
    profile.totalSignals += 1;
    return normalizeMlProfile(profile, nowMs);
  }

  if (type === 'impression' || type === 'dwell') {
    const dwellMs = Math.max(0, Math.round(Number(event.dwellMs || 0)));
    const key = optionKey || serviceId;
    if (key) {
      const prev = profile.itemEngagement[key] || { lastSeenAtMs: 0, skipCount: 0, engagedCount: 0, totalDwellMs: 0 };
      const isQuickSkip = dwellMs > 0 && dwellMs < 1400;
      const isEngaged = dwellMs >= 4500;
      profile.itemEngagement[key] = {
        lastSeenAtMs: nowMs,
        skipCount: prev.skipCount + (isQuickSkip ? 1 : 0),
        engagedCount: prev.engagedCount + (isEngaged ? 1 : 0),
        totalDwellMs: prev.totalDwellMs + dwellMs,
      };
      if (isEngaged) {
        const dwellBoost = clamp((dwellMs - 3000) / 15000, 0.25, 0.85);
        if (serviceId) addScore(profile.serviceScores, serviceId, dwellBoost * 0.7);
        if (categoryId) addScore(profile.categoryScores, categoryId, dwellBoost * 0.4);
        if (optionKey) addScore(profile.optionScores, optionKey, dwellBoost);
      } else if (isQuickSkip) {
        if (optionKey) addScore(profile.optionScores, optionKey, -0.25);
        if (serviceId) addScore(profile.serviceScores, serviceId, -0.1);
      }
    }
    profile.updatedAtMs = nowMs;
    return normalizeMlProfile(profile, nowMs);
  }

  const weights = SIGNAL_WEIGHTS[type];
  if (!weights) {
    profile.updatedAtMs = nowMs;
    return normalizeMlProfile(profile, nowMs);
  }

  profile.totalSignals += 1;
  profile.updatedAtMs = nowMs;

  if (serviceId) addScore(profile.serviceScores, serviceId, weights.service);
  if (categoryId) addScore(profile.categoryScores, categoryId, weights.category);
  if (optionKey) addScore(profile.optionScores, optionKey, weights.option);

  const tokens = [
    ...extractTokens(event.query || ''),
    ...extractTokens(label),
    ...extractTokens(event.categoryName || categoryId),
  ];
  for (const token of tokens) {
    addScore(profile.tagWeights, token, weights.tag);
  }

  if (categoryId && weights.context) {
    profile.seasonCategoryScores[saContext.season] = profile.seasonCategoryScores[saContext.season] || {};
    addScore(profile.seasonCategoryScores[saContext.season], categoryId, weights.context);

    profile.paydayCategoryScores[saContext.paydayPhase] = profile.paydayCategoryScores[saContext.paydayPhase] || {};
    addScore(profile.paydayCategoryScores[saContext.paydayPhase], categoryId, weights.context);
  }
  if (serviceId && weights.context) {
    profile.paydayServiceScores[saContext.paydayPhase] = profile.paydayServiceScores[saContext.paydayPhase] || {};
    addScore(profile.paydayServiceScores[saContext.paydayPhase], serviceId, weights.context);
  }

  if (type === 'unlike' && optionKey) {
    const prevEng = profile.itemEngagement[optionKey] || { lastSeenAtMs: nowMs, skipCount: 0, engagedCount: 0, totalDwellMs: 0 };
    profile.itemEngagement[optionKey] = {
      ...prevEng,
      skipCount: prevEng.skipCount + 1,
    };
  }

  if (type === 'ask') {
    const questionText = String(event.message || event.question || '').toLowerCase();
    if (/\b(price|cost|how much|expensive|cheap|afford|fee|pay|rate|quote)\b/.test(questionText)) {
      if (priceValue > 0) {
        profile.pricePreference = updatePricePreference(profile.pricePreference, Math.round(priceValue * 0.78), 0.25);
      } else if (profile.pricePreference.ema > 0) {
        profile.pricePreference.ema = Math.round(profile.pricePreference.ema * 0.95);
      }
    }
  }

  if ((type === 'draft_started' || type === 'book_click') && serviceId) {
    const prevAbandon = profile.abandonmentByService[serviceId];
    profile.abandonmentByService[serviceId] = {
      count: Math.max(0, Number(prevAbandon?.count || 0)) + (prevAbandon?.pendingConversion ? 1 : 0),
      lastAtMs: nowMs,
      lastOptionId: optionId || prevAbandon?.lastOptionId || '',
      lastPriceValue: priceValue > 0 ? Math.round(priceValue) : (prevAbandon?.lastPriceValue || 0),
      lastLabel: label || prevAbandon?.lastLabel || '',
      pendingConversion: true,
    };
    if (priceValue > 0 && profile.pricePreference.count === 0) {
      profile.pricePreference = updatePricePreference(profile.pricePreference, priceValue, 0.25);
    }
  }

  if (type === 'draft_abandoned' && serviceId) {
    const prevAbandon = profile.abandonmentByService[serviceId] || { count: 0 };
    const nextCount = Number(prevAbandon.count || 0) + 1;
    profile.abandonmentByService[serviceId] = {
      count: nextCount,
      lastAtMs: nowMs,
      lastOptionId: optionId || prevAbandon.lastOptionId || '',
      lastPriceValue: priceValue > 0 ? Math.round(priceValue) : (prevAbandon.lastPriceValue || 0),
      lastLabel: label || prevAbandon.lastLabel || '',
    };
    if (priceValue > 0) {
      const targetAnchor = Math.round(priceValue * (nextCount >= 2 ? 0.7 : 0.85));
      profile.pricePreference = updatePricePreference(profile.pricePreference, targetAnchor, 0.3);
    }
  }

  if ((type === 'booking_confirmed' || type === 'booking_completed') && serviceId) {
    const prevBook = profile.bookingsByService[serviceId] || {
      count: 0,
      completedCount: 0,
      lastBookedAtMs: 0,
      lastCompletedAtMs: 0,
      lastCanceledAtMs: 0,
      lastOptionId: '',
      lastLabel: '',
    };
    profile.bookingsByService[serviceId] = {
      ...prevBook,
      count: type === 'booking_confirmed' || prevBook.count === 0 ? prevBook.count + 1 : prevBook.count,
      completedCount: type === 'booking_completed' ? prevBook.completedCount + 1 : prevBook.completedCount,
      lastBookedAtMs: type === 'booking_confirmed' ? nowMs : Math.max(prevBook.lastBookedAtMs, nowMs),
      lastCompletedAtMs: type === 'booking_completed' ? nowMs : prevBook.lastCompletedAtMs,
      lastOptionId: optionId || prevBook.lastOptionId,
      lastLabel: label || prevBook.lastLabel,
    };
    if (profile.abandonmentByService[serviceId]) {
      delete profile.abandonmentByService[serviceId];
    }
    if (priceValue > 0) {
      profile.pricePreference = updatePricePreference(
        profile.pricePreference,
        priceValue,
        type === 'booking_completed' ? 0.42 : 0.3,
      );
    }
  }

  if (type === 'booking_canceled' && serviceId) {
    const prevBook = profile.bookingsByService[serviceId] || {
      count: 0,
      completedCount: 0,
      lastBookedAtMs: 0,
      lastCompletedAtMs: 0,
      lastCanceledAtMs: 0,
      lastOptionId: '',
      lastLabel: '',
    };
    profile.bookingsByService[serviceId] = {
      ...prevBook,
      lastCanceledAtMs: nowMs,
      lastLabel: label || prevBook.lastLabel,
    };
  }

  return normalizeMlProfile(profile, nowMs);
}

function computeGlobalStatsPrior(stats = null) {
  if (!stats || typeof stats !== 'object') return 0;
  const likes = Math.max(0, Number(stats.likes ?? stats.likesCount ?? 0));
  const shares = Math.max(0, Number(stats.shares ?? stats.sharesCount ?? 0));
  const asks = Math.max(0, Number(stats.asks ?? stats.asksCount ?? 0));
  const bookings = Math.max(0, Number(stats.bookings ?? stats.bookingsCount ?? 0));
  const weightedPop = (bookings * 3.8) + (shares * 2.2) + (likes * 1.3) + (asks * 0.7);
  if (weightedPop <= 0) return 0;
  return clamp(Math.log1p(weightedPop) * 0.55, 0, 2.8);
}

function computeContextualPrior(item = {}, saContext = getSouthAfricanContext()) {
  const category = sanitizeKeySegment(item.categoryId || item.categoryName || '', '');
  const text = `${item.title || ''} ${item.parentServiceLabel || ''} ${item.categoryName || ''} ${item.description || ''}`.toLowerCase();
  const price = Number(item.priceValue || 0);
  let score = 0;

  if (saContext.paydayPhase === 'payday_window') {
    if (/deep|full|package|bundle|combo|braid|install|makeover|maintenance|paint/i.test(text) || price >= 350) {
      score += 0.55;
    }
  } else if (saContext.paydayPhase === 'mid_month_pay') {
    if (price >= 180 && price <= 450) score += 0.35;
  } else {
    if (price > 0 && price <= 280) score += 0.45;
    if (/quick|express|standard|wash|touch|trim|repair|fix/i.test(text)) score += 0.25;
  }

  if (saContext.season === 'summer') {
    if (/garden|lawn|outdoor|pool|braid|hair|beauty|makeup|nails|car|wash|event|errand/i.test(text) || /outdoor|beauty|auto/.test(category)) {
      score += 0.45;
    }
  } else if (saContext.season === 'winter') {
    if (/indoor|clean|laundry|iron|dry|plumb|electric|geyser|heater|deep/i.test(text) || /clean|laundry|handyman|home/.test(category)) {
      score += 0.45;
    }
  } else if (saContext.season === 'spring') {
    if (/spring|clean|garden|declutter|paint|deep|maintenance/i.test(text) || /clean|garden|handyman/.test(category)) {
      score += 0.4;
    }
  } else if (saContext.season === 'autumn') {
    if (/clean|laundry|maintenance|repair|organize/i.test(text)) {
      score += 0.3;
    }
  }

  if (saContext.isWeekend) {
    if (/clean|laundry|garden|braid|hair|beauty|groom/i.test(text)) score += 0.25;
  }

  return clamp(score, 0, 1.4);
}

function scoreCandidateForCustomer(candidate = {}, rawProfile = null, { stats = null, nowMs = Date.now() } = {}) {
  const saContext = getSouthAfricanContext(nowMs);
  const decayedProfile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);

  const serviceId = sanitizeKeySegment(candidate.serviceId || candidate.id || '', '');
  const optionId = sanitizeKeySegment(candidate.optionId || '', '');
  const categoryId = sanitizeKeySegment(candidate.categoryId || candidate.categoryName || '', '');
  const variationKey = resolveFeedItemVariationKey(candidate);
  const optionKey = serviceId ? buildOptionStatKey(serviceId, optionId || 'default', variationKey) : '';
  const priceValue = Number(candidate.priceValue || 0);

  let score = 0;

  // 1. Personal historical affinities
  score += Number(decayedProfile.serviceScores[serviceId] || 0) * 1.15;
  score += Number(decayedProfile.categoryScores[categoryId] || 0) * 0.9;
  if (optionKey) {
    score += Number(decayedProfile.optionScores[optionKey] || 0) * 1.25;
  }

  // 2. Tag overlap
  const candidateTokens = extractTokens(
    `${candidate.title || ''} ${candidate.optionTitle || ''} ${candidate.variationLabel || ''} ${candidate.categoryName || ''} ${candidate.description || ''}`,
  );
  if (candidateTokens.length) {
    let tagSum = 0;
    for (const token of candidateTokens) {
      tagSum += Number(decayedProfile.tagWeights[token] || 0);
    }
    score += clamp(tagSum / Math.sqrt(candidateTokens.length), -2.5, 4.5);
  }

  // 3. Learned SA season + payday-phase interaction affinities
  const learnedSeasonScore = Number(decayedProfile.seasonCategoryScores?.[saContext.season]?.[categoryId] || 0);
  const learnedPaydayCatScore = Number(decayedProfile.paydayCategoryScores?.[saContext.paydayPhase]?.[categoryId] || 0);
  const learnedPaydaySvcScore = Number(decayedProfile.paydayServiceScores?.[saContext.paydayPhase]?.[serviceId] || 0);
  score += (learnedSeasonScore * 0.7) + (learnedPaydayCatScore * 0.65) + (learnedPaydaySvcScore * 0.8);

  // 4. Contextual SA priors & Global Crowd Stats Prior
  score += computeContextualPrior(candidate, saContext);
  score += computeGlobalStatsPrior(stats || candidate.stats);

  // 5. Price comfort Gaussian band
  const preferredPrice = Number(decayedProfile.pricePreference?.ema || 0);
  if (preferredPrice > 0 && priceValue > 0) {
    const band = Math.max(90, preferredPrice * 0.55);
    const diff = priceValue - preferredPrice;
    const priceFit = Math.exp(-((diff / band) ** 2)) * 0.9;
    score += priceFit;
  }

  // 6. Repeat-service cadence (cooldown immediately after booking, due-again lift after 7-28 days)
  const bookingHistory = decayedProfile.bookingsByService?.[serviceId];
  if (bookingHistory) {
    const lastBookingMs = Math.max(
      Number(bookingHistory.lastCompletedAtMs || 0),
      Number(bookingHistory.lastBookedAtMs || 0),
    );
    if (lastBookingMs > 0) {
      const hoursAgo = Math.max(0, (nowMs - lastBookingMs) / HOUR_MS);
      const daysAgo = hoursAgo / 24;
      if (hoursAgo < 36) {
        score -= 1.35;
      } else if (daysAgo >= 6 && daysAgo <= 30) {
        const distanceFromTwoWeeks = Math.abs(daysAgo - 14) / 14;
        score += clamp((1 - distanceFromTwoWeeks * 0.55) * 1.55, 0.3, 1.55);
      }
    }
  }

  // 7. Abandoned booking recovery intelligence
  const abandoned = decayedProfile.abandonmentByService?.[serviceId];
  if (abandoned && abandoned.lastAtMs > 0) {
    const hoursSinceAbandon = Math.max(0, (nowMs - abandoned.lastAtMs) / HOUR_MS);
    if (hoursSinceAbandon <= 72) {
      const recency = 1 - (hoursSinceAbandon / 72);
      score += 2.1 * recency;
      const lastPrice = Number(abandoned.lastPriceValue || 0);
      if (abandoned.count >= 2 && lastPrice > 0 && priceValue > 0) {
        if (priceValue < lastPrice * 0.88) score += 0.85;
        else if (priceValue >= lastPrice) score -= 0.75;
      }
    }
  }

  // 8. Impression fatigue / quick skip penalty
  const eng = optionKey ? decayedProfile.itemEngagement?.[optionKey] : null;
  if (eng) {
    if (eng.skipCount > 0) {
      score -= clamp(eng.skipCount * 0.45, 0, 2.2);
    }
    if (eng.lastSeenAtMs > 0) {
      const minsAgo = (nowMs - eng.lastSeenAtMs) / 60000;
      if (minsAgo >= 0 && minsAgo < 8) {
        score -= 0.55;
      }
    }
  }

  return Math.round(score * 1000) / 1000;
}

function findMatchingIdInList(items = [], requestedId = '') {
  const cleanRequested = String(requestedId || '').trim();
  if (!cleanRequested || !Array.isArray(items) || !items.length) return '';

  const exact = items.find((entry) => entry?.id === cleanRequested);
  if (exact) return exact.id;

  const baseMatch = items.find((entry) => entry?.baseOptionCardId === cleanRequested);
  if (baseMatch) return baseMatch.id;

  const normalizedReq = cleanRequested.toLowerCase();
  const optionPrefixMatch = items.find((entry) => {
    const svc = String(entry?.serviceId || '').trim().toLowerCase();
    const opt = String(entry?.optionId || '').trim().toLowerCase();
    return Boolean(svc && opt && normalizedReq.startsWith(`${svc}__${opt}`));
  });
  return optionPrefixMatch ? optionPrefixMatch.id : '';
}

function rankFeedItems(
  items = [],
  rawProfile = null,
  {
    statsByOptionKey = null,
    priorityId = '',
    excludeFirstId = '',
    nowMs = Date.now(),
    explorationJitter = 0.65,
    randomFn = Math.random,
  } = {},
) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (list.length <= 1) return [...list];

  const statsLookup = statsByOptionKey instanceof Map
    ? (key) => statsByOptionKey.get(key)
    : (statsByOptionKey && typeof statsByOptionKey === 'object' ? (key) => statsByOptionKey[key] : () => null);

  const scored = list.map((item) => {
    const optKey = buildOptionStatKey(
      item.serviceId,
      item.optionId || 'default',
      resolveFeedItemVariationKey(item),
    );
    const stats = item.stats || statsLookup(optKey) || null;
    const baseScore = scoreCandidateForCustomer(item, rawProfile, { stats, nowMs });
    const jitter = explorationJitter > 0 ? (randomFn() - 0.5) * 2 * explorationJitter : 0;
    return {
      item,
      serviceId: sanitizeKeySegment(item.serviceId || item.id || '', 'svc'),
      categoryId: sanitizeKeySegment(item.categoryId || 'general', 'general'),
      score: baseScore + jitter,
      baseScore,
    };
  });

  scored.sort((a, b) => b.score - a.score || String(a.item.id).localeCompare(String(b.item.id)));

  // Pin shared deep link priority item first if present
  const matchedPriorityId = findMatchingIdInList(list, priorityId);
  const result = [];
  const remaining = [...scored];

  if (matchedPriorityId) {
    const idx = remaining.findIndex((entry) => entry.item.id === matchedPriorityId);
    if (idx >= 0) {
      result.push(remaining.splice(idx, 1)[0]);
    }
  }

  // Greedy diversity reordering: prevent >2 consecutive items of same serviceId, avoid repeating same top category >2 times in top 4
  const cleanExclude = String(excludeFirstId || '').trim();
  while (remaining.length > 0) {
    let pickIdx = 0;
    const len = result.length;
    const lastSvc = len >= 1 ? result[len - 1].serviceId : '';
    const secondLastSvc = len >= 2 ? result[len - 2].serviceId : '';

    if (len === 0 && !matchedPriorityId && cleanExclude && remaining.length > 1 && remaining[0].item.id === cleanExclude) {
      pickIdx = 1;
    } else if (lastSvc && lastSvc === secondLastSvc) {
      const diverseIdx = remaining.findIndex((entry, idx) => idx < 12 && entry.serviceId !== lastSvc);
      if (diverseIdx >= 0) pickIdx = diverseIdx;
    } else if (len > 0 && len < 4) {
      const lastCat = result[len - 1].categoryId;
      if (remaining[0].categoryId === lastCat) {
        const diffCatIdx = remaining.findIndex(
          (entry, idx) => idx < 6 && entry.categoryId !== lastCat && (remaining[0].score - entry.score) < 1.25,
        );
        if (diffCatIdx >= 0) pickIdx = diffCatIdx;
      }
    }

    result.push(remaining.splice(pickIdx, 1)[0]);
  }

  return result.map((entry) => entry.item);
}

function aggregateServiceStats(service = {}, statsByOptionKey = null) {
  if (!statsByOptionKey) return null;
  const cleanSvc = sanitizeKeySegment(service.id || service.serviceId || '', '');
  if (!cleanSvc) return { likes: 0, shares: 0, asks: 0, bookings: 0 };

  const entries = statsByOptionKey instanceof Map
    ? [...statsByOptionKey.entries()]
    : Object.entries(statsByOptionKey);

  let likes = 0;
  let shares = 0;
  let asks = 0;
  let bookings = 0;
  const svcPrefix = `${cleanSvc}__`;
  const seenKeys = new Set();

  for (const [key, st] of entries) {
    const cleanKey = String(key || '').trim();
    if (!st || !cleanKey.startsWith(svcPrefix) || seenKeys.has(cleanKey)) continue;
    seenKeys.add(cleanKey);
    likes += Number(st.likes ?? st.likesCount ?? 0);
    shares += Number(st.shares ?? st.sharesCount ?? 0);
    asks += Number(st.asks ?? st.asksCount ?? 0);
    bookings += Number(st.bookings ?? st.bookingsCount ?? 0);
  }

  return { likes, shares, asks, bookings };
}

function rankWhatsAppServices(services = [], rawProfile = null, { statsByOptionKey = null, nowMs = Date.now() } = {}) {
  const list = Array.isArray(services) ? services.filter(Boolean) : [];
  if (list.length <= 1) return [...list];

  const scored = list.map((service, index) => {
    const options = Array.isArray(service.options) ? service.options : [];
    const pricedOptions = options
      .map((opt) => Number(opt?.price ?? 0))
      .filter((val) => Number.isFinite(val) && val > 0);
    const avgOptionPrice = pricedOptions.length
      ? pricedOptions.reduce((sum, val) => sum + val, 0) / pricedOptions.length
      : Number(service.pricing?.basePrice || 0);

    const aggStats = aggregateServiceStats(service, statsByOptionKey);
    const baseCandidate = {
      serviceId: service.id,
      title: service.label || service.id,
      categoryId: service.categoryId || '',
      categoryName: service.categoryName || '',
      description: service.description || '',
      priceValue: avgOptionPrice,
    };

    let bestScore = scoreCandidateForCustomer(baseCandidate, rawProfile, { stats: aggStats, nowMs });
    for (const opt of options.slice(0, 8)) {
      const optScore = scoreCandidateForCustomer({
        ...baseCandidate,
        optionId: opt.id || '',
        optionTitle: opt.title || '',
        priceValue: Number(opt.price || avgOptionPrice || 0),
      }, rawProfile, { stats: aggStats, nowMs });
      if (optScore > bestScore) bestScore = optScore;
    }

    return { service, score: bestScore, index };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.service);
}

function buildWhatsAppMlContextDigest(rawProfile = null, rankedServices = [], nowMs = Date.now()) {
  const saContext = getSouthAfricanContext(nowMs);
  const profile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);

  const topRecommendedServices = (Array.isArray(rankedServices) ? rankedServices : [])
    .slice(0, 4)
    .map((svc) => ({
      id: String(svc.id || ''),
      label: String(svc.label || svc.id || ''),
      categoryId: String(svc.categoryId || ''),
    }))
    .filter((entry) => entry.id && entry.label);

  let recentAbandonedService = null;
  for (const [svcId, info] of Object.entries(profile.abandonmentByService || {})) {
    const hoursAgo = (nowMs - Number(info.lastAtMs || 0)) / HOUR_MS;
    if (hoursAgo >= 0 && hoursAgo <= 72) {
      if (!recentAbandonedService || hoursAgo < recentAbandonedService.hoursAgo) {
        recentAbandonedService = {
          id: svcId,
          label: info.lastLabel || svcId,
          hoursAgo: Math.round(hoursAgo),
        };
      }
    }
  }

  let repeatDueService = null;
  for (const [svcId, info] of Object.entries(profile.bookingsByService || {})) {
    const lastMs = Math.max(Number(info.lastCompletedAtMs || 0), Number(info.lastBookedAtMs || 0));
    if (!lastMs) continue;
    const daysAgo = (nowMs - lastMs) / DAY_MS;
    if (daysAgo >= 6 && daysAgo <= 35) {
      if (!repeatDueService || daysAgo < repeatDueService.daysAgo) {
        repeatDueService = {
          id: svcId,
          label: info.lastLabel || svcId,
          daysAgo: Math.round(daysAgo),
        };
      }
    }
  }

  return {
    southAfricaContext: {
      season: saContext.season,
      paydayPhase: saContext.paydayPhase,
      dayPart: saContext.dayPart,
      isWeekend: saContext.isWeekend,
    },
    hasHistory: profile.totalSignals > 0,
    topRecommendedServices,
    recentAbandonedService,
    repeatDueService,
  };
}

function buildCompactWebAffinitiesForLock(rawProfile = null, nowMs = Date.now()) {
  const profile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);
  if (!profile.totalSignals) return null;
  return {
    categoryScores: pruneScoreMap(profile.categoryScores, 6, 0.2),
    serviceScores: pruneScoreMap(profile.serviceScores, 8, 0.2),
    tagWeights: pruneScoreMap(profile.tagWeights, 12, 0.2),
    priceEma: Number(profile.pricePreference?.ema || 0),
  };
}

module.exports = {
  HALF_LIFE_DAYS,
  SIGNAL_WEIGHTS,
  applyProfileDecay,
  buildCompactWebAffinitiesForLock,
  buildOptionStatKey,
  buildWhatsAppMlContextDigest,
  computeContextualPrior,
  computeGlobalStatsPrior,
  createEmptyMlProfile,
  extractTokens,
  getSouthAfricanContext,
  normalizeMlProfile,
  normalizeVariationStatKey,
  rankFeedItems,
  rankWhatsAppServices,
  recordMlInteraction,
  resolveFeedItemVariationKey,
  sanitizeKeySegment,
  scoreCandidateForCustomer,
};
