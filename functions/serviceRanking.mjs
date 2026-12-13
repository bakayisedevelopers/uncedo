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
  return Object.hasOwn(Object.prototype, cleaned) ? fallback : cleaned || fallback;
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

// Only catalog choice pairs from the rendered card are encoded. Prompts,
// display labels and customer-entered answers are never sent as features.
function catalogChoiceToken({ questionId, value } = {}) {
  if (!questionId || typeof value !== 'string' || !value) return '';
  let hash = 2166136261;
  const pair = JSON.stringify([questionId, value]);
  for (let i = 0; i < pair.length; i++) hash = Math.imul(hash ^ pair.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function variationContext(item = {}) {
  const variationKey = resolveFeedItemVariationKey(item);
  const tokens = Array.isArray(item.choiceTokens) ? item.choiceTokens
    : (item.answeredQuestions || []).map(catalogChoiceToken);
  const choiceTokens = variationKey
    ? [...new Set(tokens.filter(t => typeof t === 'string' && /^[a-f0-9]{8}$/.test(t)))].sort().slice(0, 12)
    : [];
  return { variationKey, choiceTokens };
}

// Discounted positive and negative evidence. Category observations act as a
// prior for sparse services, and service observations as a prior for options.
function normalizeEvidence(raw = {}) {
  return Object.fromEntries(Object.entries(raw || {})
    .filter(([key, e]) => /^(cat|svc|opt|var|choice):[a-z0-9_-]+$/.test(key) &&
      e && [e.pos, e.neg, e.at].every(n => Number.isFinite(n) && n >= 0))
    .sort((a, b) => b[1].at - a[1].at).slice(0, 384));
}

function evidenceAt(entry, now) {
  if (!entry) return { pos: 0, neg: 0 };
  const decay = 0.5 ** (Math.max(0, now - entry.at) / (DAY_MS * 21));
  return { pos: entry.pos * decay, neg: entry.neg * decay };
}

const outcomeEvidence = {
  like: 1, unlike: -1, ask: 1.5, share: 1.5, book_click: 2,
  draft_started: 2, booking_confirmed: 3, booking_completed: 5,
  booking_canceled: -1, search: 0.5,
};

function updateEvidence(profile, type, event, service, category, option, exactKey, choices, now) {
  let weight = outcomeEvidence[type];
  if (type === 'dwell') {
    weight = event.dwellMs >= 4500 ? 0.5 : event.dwellMs > 0 && event.dwellMs < 1400 ? -0.4 : 0;
  }
  if (!Number.isFinite(weight) || !weight) return;
  const levels = [['cat', category], ['svc', service], ['opt', option]];
  if (exactKey) {
    levels.push(['var', exactKey]);
    for (const choice of choices) levels.push(['choice', option + '__' + choice]);
    // Version 2 recorded exact variations under the option namespace.
    const oldKey = 'opt:' + exactKey;
    if (!profile.evidence['var:' + exactKey] && profile.evidence[oldKey]) {
      profile.evidence['var:' + exactKey] = profile.evidence[oldKey];
      delete profile.evidence[oldKey];
    }
  }
  for (const [level, id] of levels) {
    if (!id) continue;
    const key = level + ':' + id;
    const { pos, neg } = evidenceAt(profile.evidence[key], now);
    profile.evidence[key] = { pos: pos + Math.max(0, weight), neg: neg + Math.max(0, -weight), at: now };
  }
}

function evidenceScore(evidence, category, service, option, exactKey, choices, now) {
  let mean = 0.5;
  let uncertainty = 0;
  for (const key of ['cat:' + category, 'svc:' + service, 'opt:' + option]) {
    const { pos, neg } = evidenceAt(evidence[key], now);
    const mass = 5 + pos + neg;
    mean = (5 * mean + pos) / mass;
    uncertainty = Math.sqrt(mean * (1 - mean) / (mass + 1));
  }
  if (exactKey) {
    // Average shrunken choice estimates so longer question paths get no
    // automatic advantage. Exact-card outcomes then refine that prior.
    const optionMean = mean;
    if (choices.length) {
      mean = choices.reduce((sum, choice) => {
        const { pos, neg } = evidenceAt(evidence['choice:' + option + '__' + choice], now);
        return sum + (5 * optionMean + pos) / (5 + pos + neg);
      }, 0) / choices.length;
    }
    const exact = evidence['var:' + exactKey] || evidence['opt:' + exactKey];
    const { pos, neg } = evidenceAt(exact, now);
    const mass = 5 + pos + neg;
    mean = (5 * mean + pos) / mass;
    uncertainty = Math.sqrt(mean * (1 - mean) / (mass + 1));
  }
  return 6 * (mean - 0.5) + uncertainty;
}

function createEmptyMlProfile(nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  return {
    version: 2,
    evidence: {},
    createdAtMs: safeNow,
    updatedAtMs: safeNow,
    totalSignals: 0,
    categoryScores: {},
    serviceScores: {},
    optionScores: {},
    explicitFeedbackByService: {},
    explicitFeedbackByOption: {},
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

function normalizeExplicitFeedbackMap(raw = {}, limit = 80) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const safeCount = (value) => {
    const number = Number(value || 0);
    return Number.isFinite(number) ? Math.max(0, Math.min(100000, Math.round(number))) : 0;
  };
  const safeTimestamp = (value) => {
    const number = Number(value || 0);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  };
  return Object.fromEntries(Object.entries(raw)
    .filter(([key, entry]) => /^[a-z0-9_-]{1,180}$/i.test(key) && entry && typeof entry === 'object')
    .map(([key, entry]) => [key.toLowerCase(), {
      likes: safeCount(entry.likes),
      unlikes: safeCount(entry.unlikes),
      lastLikeAtMs: safeTimestamp(entry.lastLikeAtMs),
      lastUnlikeAtMs: safeTimestamp(entry.lastUnlikeAtMs),
      lastFeedbackAtMs: safeTimestamp(entry.lastFeedbackAtMs),
      lastFeedbackType: ['like', 'unlike'].includes(entry.lastFeedbackType) ? entry.lastFeedbackType : '',
    }])
    .sort((a, b) => b[1].lastFeedbackAtMs - a[1].lastFeedbackAtMs)
    .slice(0, limit));
}

function recordExplicitFeedback(map, key, type, nowMs) {
  if (!key || !['like', 'unlike'].includes(type)) return;
  const previous = map[key] || { likes: 0, unlikes: 0, lastLikeAtMs: 0, lastUnlikeAtMs: 0 };
  map[key] = {
    ...previous,
    likes: previous.likes + (type === 'like' ? 1 : 0),
    unlikes: previous.unlikes + (type === 'unlike' ? 1 : 0),
    lastLikeAtMs: type === 'like' ? nowMs : previous.lastLikeAtMs,
    lastUnlikeAtMs: type === 'unlike' ? nowMs : previous.lastUnlikeAtMs,
    lastFeedbackAtMs: nowMs,
    lastFeedbackType: type,
  };
}

function mergeExplicitFeedbackMaps(left = {}, right = {}) {
  const merged = { ...left };
  for (const [key, incoming] of Object.entries(right || {})) {
    const current = merged[key] || { likes: 0, unlikes: 0, lastLikeAtMs: 0, lastUnlikeAtMs: 0, lastFeedbackAtMs: 0, lastFeedbackType: '' };
    const incomingIsLatest = incoming.lastFeedbackAtMs > current.lastFeedbackAtMs;
    merged[key] = {
      likes: current.likes + incoming.likes,
      unlikes: current.unlikes + incoming.unlikes,
      lastLikeAtMs: Math.max(current.lastLikeAtMs, incoming.lastLikeAtMs),
      lastUnlikeAtMs: Math.max(current.lastUnlikeAtMs, incoming.lastUnlikeAtMs),
      lastFeedbackAtMs: Math.max(current.lastFeedbackAtMs, incoming.lastFeedbackAtMs),
      lastFeedbackType: incomingIsLatest ? incoming.lastFeedbackType : current.lastFeedbackType,
    };
  }
  return merged;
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
        intervalDays: clamp(entry.intervalDays || 0, 0, 365),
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
    version: 2,
    evidence: normalizeEvidence(raw.evidence),
    createdAtMs: Number(raw.createdAtMs || nowMs) || nowMs,
    updatedAtMs: Number(raw.updatedAtMs || nowMs) || nowMs,
    lastActivityAtMs: Number(raw.lastActivityAtMs || raw.updatedAtMs || nowMs),
    totalSignals: Math.max(0, Math.round(Number(raw.totalSignals || 0))),
    categoryScores: pruneScoreMap(raw.categoryScores, 30),
    serviceScores: pruneScoreMap(raw.serviceScores, 50),
    optionScores: pruneScoreMap(raw.optionScores, 80),
    explicitFeedbackByService: normalizeExplicitFeedbackMap(raw.explicitFeedbackByService, 50),
    explicitFeedbackByOption: normalizeExplicitFeedbackMap(raw.explicitFeedbackByOption, 80),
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
  profile.lastActivityAtMs = nowMs;
  const type = normalizeToken(event.type || event.action || '');
  const serviceId = sanitizeKeySegment(event.serviceId || '', '');
  const optionId = sanitizeKeySegment(event.optionId || '', '');
  const categoryId = sanitizeKeySegment(event.categoryId || '', '');
  const { variationKey, choiceTokens } = variationContext(event);
  const optionKey = serviceId ? buildOptionStatKey(serviceId, optionId || 'default', variationKey) : '';
  const priceValue = Number(event.priceValue || event.quotedTotal || 0);
  const label = String(event.title || event.serviceLabel || event.label || '').trim().slice(0, 120);
  const saContext = getSouthAfricanContext(nowMs);

  if (dedupeKey) {
    profile.recentEventKeys = [...profile.recentEventKeys, dedupeKey].slice(-40);
  }

  updateEvidence(profile, type, event, serviceId, categoryId, buildOptionStatKey(serviceId, optionId), variationKey && optionKey, choiceTokens, nowMs);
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
    if (wa.optionScores && typeof wa.optionScores === 'object') {
      for (const [k, v] of Object.entries(wa.optionScores)) {
        const key = String(k || '').trim().toLowerCase();
        if (/^[a-z0-9_-]{1,180}$/.test(key)) addScore(profile.optionScores, key, Number(v || 0) * 0.65);
      }
    }
    if (wa.variationEvidence && typeof wa.variationEvidence === 'object') {
      for (const [key, incoming] of Object.entries(wa.variationEvidence)) {
        if (!/^(opt|var|choice):[a-z0-9_-]{1,180}$/.test(key) || !incoming || typeof incoming !== 'object') continue;
        const pos = clamp(incoming.pos, 0, 20) * 0.65;
        const neg = clamp(incoming.neg, 0, 20) * 0.65;
        const current = evidenceAt(profile.evidence[key], nowMs);
        if (pos + neg > 0) profile.evidence[key] = { pos: current.pos + pos, neg: current.neg + neg, at: nowMs };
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

  if ((type === 'like' || type === 'unlike') && serviceId) {
    if (!optionId && !variationKey) {
      recordExplicitFeedback(profile.explicitFeedbackByService, serviceId, type, nowMs);
    }
    recordExplicitFeedback(
      profile.explicitFeedbackByOption,
      optionKey || buildOptionStatKey(serviceId, optionId || 'default', variationKey),
      type,
      nowMs,
    );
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
      intervalDays: type === 'booking_completed' && prevBook.lastCompletedAtMs &&
        nowMs - prevBook.lastCompletedAtMs >= DAY_MS
        ? Math.min(365, (nowMs - prevBook.lastCompletedAtMs) / DAY_MS) * (prevBook.intervalDays ? 0.4 : 1)
          + (prevBook.intervalDays || 0) * 0.6
        : prevBook.intervalDays || 0,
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
  const profile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);
  return scorePreparedCandidate(candidate, profile, getSouthAfricanContext(nowMs), stats, nowMs);
}

function scorePreparedCandidate(candidate, decayedProfile, saContext, stats, nowMs) {
  const serviceId = sanitizeKeySegment(candidate.serviceId || candidate.id || '', '');
  const optionId = sanitizeKeySegment(candidate.optionId || '', '');
  const categoryId = sanitizeKeySegment(candidate.categoryId || candidate.categoryName || '', '');
  const { variationKey, choiceTokens } = variationContext(candidate);
  const optionKey = serviceId ? buildOptionStatKey(serviceId, optionId || 'default', variationKey) : '';
  const priceValue = Number(candidate.priceValue || 0);

  let score = evidenceScore(decayedProfile.evidence, categoryId, serviceId, buildOptionStatKey(serviceId, optionId), variationKey && optionKey, choiceTokens, nowMs);

  // 1. Personal historical affinities
  score += 3 * Math.tanh(Number(decayedProfile.serviceScores[serviceId] || 0) / 3);
  score += 2 * Math.tanh(Number(decayedProfile.categoryScores[categoryId] || 0) / 3);
  if (optionKey) {
    score += 3 * Math.tanh(Number(decayedProfile.optionScores[optionKey] || 0) / 3);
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
  score += 2 * Math.tanh((learnedSeasonScore + learnedPaydayCatScore + learnedPaydaySvcScore) / 5);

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
      } else if (bookingHistory.intervalDays > 0) {
        score += 1.8 * Math.exp(-((Math.log(daysAgo / bookingHistory.intervalDays) / 0.45) ** 2));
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
    if (hoursSinceAbandon >= 0 && hoursSinceAbandon <= 72) {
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

  const profile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);
  const context = getSouthAfricanContext(nowMs);
  const scored = list.map((item) => {
    const optKey = buildOptionStatKey(
      item.serviceId,
      item.optionId || 'default',
      resolveFeedItemVariationKey(item),
    );
    const stats = item.stats || statsLookup(optKey) || null;
    const baseScore = scorePreparedCandidate(item, profile, context, stats, nowMs);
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

  const profile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);
  const context = getSouthAfricanContext(nowMs);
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

    let bestScore = scorePreparedCandidate(baseCandidate, profile, context, aggStats, nowMs);
    for (const opt of options.slice(0, 8)) {
      const optScore = scorePreparedCandidate({
        ...baseCandidate,
        optionId: opt.id || '',
        optionTitle: opt.title || '',
        priceValue: Number(opt.price || avgOptionPrice || 0),
      }, profile, context, aggStats, nowMs);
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

  const catalog = (Array.isArray(rankedServices) ? rankedServices : [])
    .filter((service) => service && typeof service === 'object')
    .map((service) => [sanitizeKeySegment(service.id || '', ''), service])
    .filter(([id]) => id);
  const catalogById = new Map(catalog);
  const humanize = (value = '') => String(value || '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .slice(0, 120);
  const serviceLabel = (serviceId) => {
    const service = catalogById.get(serviceId);
    return String(service?.label || humanize(serviceId)).trim().slice(0, 120);
  };
  const categoryLabel = (categoryId) => {
    const service = catalog.find(([, entry]) => sanitizeKeySegment(entry.categoryId || '', '') === categoryId)?.[1];
    return String(service?.categoryName || humanize(categoryId)).trim().slice(0, 100);
  };
  const optionLabel = (serviceId, optionId) => {
    const service = catalogById.get(serviceId);
    const option = (Array.isArray(service?.options) ? service.options : [])
      .find((entry) => sanitizeKeySegment(entry?.id || '', '') === optionId);
    return String(option?.title || humanize(optionId)).trim().slice(0, 120);
  };
  const safeDaysAgo = (timestamp) => {
    const value = Number(timestamp || 0);
    if (!value || value > nowMs) return null;
    return Math.max(0, Math.floor((nowMs - value) / DAY_MS));
  };

  const topRecommendedServices = catalog.slice(0, 4)
    .map(([id, service]) => ({
      id,
      label: String(service.label || humanize(id)).trim().slice(0, 120),
      categoryId: sanitizeKeySegment(service.categoryId || '', ''),
      categoryName: String(service.categoryName || '').trim().slice(0, 100),
    }))
    .filter((entry) => entry.id && entry.label);

  const recentExplicitAbandonments = [];
  const unfinishedBookingInterests = [];
  for (const [serviceId, info] of Object.entries(profile.abandonmentByService || {})) {
    const hoursAgo = (nowMs - Number(info.lastAtMs || 0)) / HOUR_MS;
    const lastBookedAtMs = Number(profile.bookingsByService?.[serviceId]?.lastBookedAtMs || 0);
    if (hoursAgo < 0 || hoursAgo > 72 || Number(info.lastAtMs || 0) <= lastBookedAtMs) continue;
    const candidate = { id: serviceId, label: serviceLabel(serviceId), hoursAgo: Math.round(hoursAgo) };
    if (info.pendingConversion === true) {
      if (hoursAgo >= 0.5) unfinishedBookingInterests.push(candidate);
    } else if (Number(info.count || 0) > 0) {
      recentExplicitAbandonments.push(candidate);
    }
  }
  const recentAbandonedService = recentExplicitAbandonments.sort((a, b) => a.hoursAgo - b.hoursAgo)[0] || null;
  const unfinishedBookingInterest = unfinishedBookingInterests.sort((a, b) => a.hoursAgo - b.hoursAgo)[0] || null;

  const bookingEntries = Object.entries(profile.bookingsByService || {})
    .map(([serviceId, info]) => ({
      serviceId,
      serviceName: serviceLabel(serviceId),
      bookingCount: Math.max(0, Number(info.count || 0)),
      completedCount: Math.max(0, Number(info.completedCount || 0)),
      lastBookedDaysAgo: safeDaysAgo(info.lastBookedAtMs),
      lastCompletedDaysAgo: safeDaysAgo(info.lastCompletedAtMs),
      lastOptionName: info.lastOptionId ? optionLabel(serviceId, info.lastOptionId) : '',
      lastActivityAtMs: Math.max(Number(info.lastBookedAtMs || 0), Number(info.lastCompletedAtMs || 0)),
    }))
    .filter((entry) => entry.bookingCount > 0 || entry.completedCount > 0);
  const recentBookings = [...bookingEntries]
    .sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs)
    .slice(0, 5)
    .map(({ lastActivityAtMs, ...entry }) => entry);
  const mostBookedServices = [...bookingEntries]
    .sort((a, b) => b.bookingCount - a.bookingCount || b.completedCount - a.completedCount || b.lastActivityAtMs - a.lastActivityAtMs)
    .slice(0, 5)
    .map(({ lastActivityAtMs, ...entry }) => entry);
  const bookingSummary = {
    totalBookings: bookingEntries.reduce((sum, entry) => sum + entry.bookingCount, 0),
    totalCompleted: bookingEntries.reduce((sum, entry) => sum + entry.completedCount, 0),
    mostBookedServices,
    recentBookings,
  };

  const repeatDueCandidates = [];
  for (const [serviceId, info] of Object.entries(profile.bookingsByService || {})) {
    const completedAtMs = Number(info.lastCompletedAtMs || 0);
    if (!completedAtMs || !Number(info.completedCount || 0)) continue;
    const daysAgo = (nowMs - completedAtMs) / DAY_MS;
    const interval = Number(info.intervalDays || 14);
    if (daysAgo >= interval * 0.5 && daysAgo <= interval * 2.5) {
      repeatDueCandidates.push({ id: serviceId, label: serviceLabel(serviceId), daysAgo: Math.round(daysAgo) });
    }
  }
  const repeatDueService = repeatDueCandidates.sort((a, b) => a.daysAgo - b.daysAgo)[0] || null;

  const explicitPreferences = { likedServices: [], dislikedServices: [], likedOptions: [], dislikedOptions: [] };
  const feedbackCutoffMs = nowMs - (180 * DAY_MS);
  for (const [serviceId, feedback] of Object.entries(profile.explicitFeedbackByService || {})) {
    if (feedback.lastFeedbackAtMs < feedbackCutoffMs || !feedback.lastFeedbackType) continue;
    const target = feedback.lastFeedbackType === 'like' ? explicitPreferences.likedServices : explicitPreferences.dislikedServices;
    target.push({ serviceId, serviceName: serviceLabel(serviceId) });
  }
  const optionFeedback = profile.explicitFeedbackByOption || {};
  for (const [serviceId, service] of catalog) {
    for (const option of Array.isArray(service.options) ? service.options : []) {
      const optionId = sanitizeKeySegment(option?.id || '', '');
      if (!optionId) continue;
      const baseKey = buildOptionStatKey(serviceId, optionId);
      const related = Object.entries(optionFeedback)
        .filter(([key, feedback]) => (key === baseKey || key.startsWith(`${baseKey}__`)) && feedback.lastFeedbackAtMs >= feedbackCutoffMs)
        .map(([key, feedback]) => ({ key, feedback }));
      if (!related.length) continue;
      const directions = [...new Set(related.map((row) => row.feedback.lastFeedbackType).filter((type) => ['like', 'unlike'].includes(type)))];
      if (directions.length !== 1) continue;
      const target = directions[0] === 'like' ? explicitPreferences.likedOptions : explicitPreferences.dislikedOptions;
      target.push({
        serviceName: serviceLabel(serviceId),
        optionName: String(option.title || humanize(optionId)).trim().slice(0, 120),
        variationSpecificSignals: related.some((row) => row.key !== baseKey),
      });
    }
  }
  for (const key of ['likedServices', 'dislikedServices', 'likedOptions', 'dislikedOptions']) {
    explicitPreferences[key] = explicitPreferences[key].slice(0, 5);
  }

  const preferredCategories = Object.entries(profile.categoryScores || {})
    .filter(([categoryId, score]) => {
      const evidence = evidenceAt(profile.evidence[`cat:${categoryId}`], nowMs);
      return score >= 1.2 && evidence.pos > 0 && evidence.pos >= evidence.neg;
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([categoryId, score]) => ({
      categoryName: categoryLabel(categoryId),
      strength: score >= 3 ? 'strong' : 'emerging',
    }));
  const strongServiceInterests = Object.entries(profile.serviceScores || {})
    .filter(([serviceId, score]) => {
      const evidence = evidenceAt(profile.evidence[`svc:${serviceId}`], nowMs);
      return score >= 1.5 && evidence.pos > 0 && evidence.pos >= evidence.neg;
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([serviceId, score]) => ({
      serviceName: serviceLabel(serviceId),
      strength: score >= 3 ? 'strong' : 'emerging',
    }));

  const totalSignals = profile.totalSignals;
  const hasHistory = totalSignals > 0 || bookingEntries.length > 0 || Object.keys(profile.explicitFeedbackByService || {}).length > 0;
  return {
    southAfricaContext: {
      season: saContext.season,
      paydayPhase: saContext.paydayPhase,
      dayPart: saContext.dayPart,
      isWeekend: saContext.isWeekend,
    },
    hasHistory,
    topRecommendedServices,
    strongServiceInterests,
    preferredCategories,
    explicitPreferences,
    bookingSummary,
    recentAbandonedService,
    unfinishedBookingInterest,
    repeatDueService,
  };
}

function buildCompactWebAffinitiesForLock(rawProfile = null, nowMs = Date.now()) {
  const profile = applyProfileDecay(normalizeMlProfile(rawProfile, nowMs), nowMs);
  if (!profile.totalSignals) return null;
  const variationEvidence = Object.fromEntries(Object.entries(profile.evidence)
    .filter(([key]) => /^(opt|var|choice):[a-z0-9_-]{1,180}$/.test(key))
    .map(([key, entry]) => [key, evidenceAt(entry, nowMs)])
    .filter(([, value]) => value.pos + value.neg >= 0.15)
    .sort((a, b) => (b[1].pos + b[1].neg) - (a[1].pos + a[1].neg))
    .slice(0, 40));
  return {
    categoryScores: pruneScoreMap(profile.categoryScores, 6, 0.2),
    serviceScores: pruneScoreMap(profile.serviceScores, 8, 0.2),
    optionScores: pruneScoreMap(profile.optionScores, 24, 0.2),
    variationEvidence,
    tagWeights: pruneScoreMap(profile.tagWeights, 12, 0.2),
    priceEma: Number(profile.pricePreference?.ema || 0),
  };
}

// Keep channel histories independently owned. Combine them only while a
// verified link exists, without writing a combined profile back to either.
function combineChannelProfiles(whatsApp, web, now = Date.now()) {
  if (!web || !whatsApp) return normalizeMlProfile(web || whatsApp, now);
  const a = applyProfileDecay(normalizeMlProfile(whatsApp, now), now);
  const b = applyProfileDecay(normalizeMlProfile(web, now), now);
  const combined = { ...a, updatedAtMs: now, lastActivityAtMs: Math.max(a.lastActivityAtMs, b.lastActivityAtMs), totalSignals: a.totalSignals + b.totalSignals };
  for (const field of ['categoryScores', 'serviceScores', 'optionScores', 'tagWeights']) {
    combined[field] = { ...a[field] };
    for (const [id, value] of Object.entries(b[field])) addScore(combined[field], id, value);
  }
  combined.explicitFeedbackByService = mergeExplicitFeedbackMaps(a.explicitFeedbackByService, b.explicitFeedbackByService);
  combined.explicitFeedbackByOption = mergeExplicitFeedbackMaps(a.explicitFeedbackByOption, b.explicitFeedbackByOption);
  for (const field of ['seasonCategoryScores', 'paydayCategoryScores', 'paydayServiceScores']) {
    for (const [bucket, scores] of Object.entries(b[field])) {
      const merged = { ...combined[field][bucket] };
      for (const [key, value] of Object.entries(scores)) addScore(merged, key, value);
      combined[field][bucket] = merged;
    }
  }
  combined.evidence = { ...a.evidence };
  for (const [key, value] of Object.entries(b.evidence)) {
    const left = evidenceAt(a.evidence[key], now);
    const right = evidenceAt(value, now);
    combined.evidence[key] = { pos: left.pos + right.pos, neg: left.neg + right.neg, at: now };
  }
  combined.itemEngagement = b.itemEngagement;
  const count = a.pricePreference.count + b.pricePreference.count;
  if (count) combined.pricePreference = {
    count, ema: (a.pricePreference.ema * a.pricePreference.count + b.pricePreference.ema * b.pricePreference.count) / count,
  };
  for (const [key, draft] of Object.entries(b.abandonmentByService)) {
    const booked = a.bookingsByService[key]?.lastBookedAtMs || 0;
    if (draft.lastAtMs > Math.max(booked, a.abandonmentByService[key]?.lastAtMs || 0)) combined.abandonmentByService[key] = draft;
  }
  return normalizeMlProfile(combined, now);
}

function serviceLifecycle(profile, now = Date.now()) {
  const result = { interested: [], unfinished: [], repeatDue: [], inactive: [] };
  for (const service of new Set([...Object.keys(profile.serviceScores || {}), ...Object.keys(profile.bookingsByService || {})])) {
    const booking = profile.bookingsByService?.[service];
    const draft = profile.abandonmentByService?.[service];
    const completed = booking?.lastCompletedAtMs || 0;
    const since = (now - completed) / DAY_MS;
    if (draft && draft.lastAtMs > (booking?.lastBookedAtMs || 0) &&
        now - draft.lastAtMs >= 1800000 && now - draft.lastAtMs <= 3 * DAY_MS) result.unfinished.push(service);
    else if (!booking?.count && profile.serviceScores[service] > 1) result.interested.push(service);
    if (completed && booking.lastBookedAtMs <= completed && booking.intervalDays &&
        since >= 0.8 * booking.intervalDays && since <= 1.5 * booking.intervalDays) result.repeatDue.push(service);
    if (completed && since > Math.max(60, 2 * (booking.intervalDays || 0)) &&
        now - (profile.lastActivityAtMs || profile.updatedAtMs) > 30 * DAY_MS) result.inactive.push(service);
  }
  return result;
}

export {
  combineChannelProfiles, serviceLifecycle, variationContext,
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
