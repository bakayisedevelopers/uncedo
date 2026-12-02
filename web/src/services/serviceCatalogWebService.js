import { collection, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, firebaseConfigured } from '../firebase/config';
import {
  DEVICE_ML_PROFILE_STORAGE_KEY,
  LIKED_SERVICES_STORAGE_KEY,
  SERVICE_AI_CHATS_STORAGE_KEY,
  SERVICE_NOTES_STORAGE_KEY,
  WHATSAPP_BOOK_PHONE,
  buildAskAiRequestPayload,
  buildCatalogCategories,
  buildShareServiceUrl,
  buildWhatsAppOptionBookingUrl,
  buildWhatsAppQuestionUrl,
  extractPicturedServiceOptions,
  filterBrowseServiceOptions,
  findMatchingServiceOptionId,
  formatCompactStatCount,
  formatOptionPriceLabel,
  normalizeItemStats,
  shuffleServiceOptions,
} from './serviceCatalogModel';
import {
  buildCompactWebAffinitiesForLock,
  buildOptionStatKey,
  createEmptyMlProfile,
  getSouthAfricanContext,
  normalizeMlProfile,
  rankFeedItems,
  recordMlInteraction,
} from './feedRecommendationEngine';

export {
  WHATSAPP_BOOK_PHONE,
  buildAskAiRequestPayload,
  buildCatalogCategories,
  buildOptionStatKey,
  buildShareServiceUrl,
  buildWhatsAppOptionBookingUrl,
  buildWhatsAppQuestionUrl,
  extractPicturedServiceOptions,
  filterBrowseServiceOptions,
  findMatchingServiceOptionId,
  formatCompactStatCount,
  formatOptionPriceLabel,
  getSouthAfricanContext,
  normalizeItemStats,
  rankFeedItems,
  shuffleServiceOptions,
};

const DEFAULT_FUNCTIONS_BASE = 'https://us-central1-bakayise-uncedo-latest.cloudfunctions.net';

function functionsBase() {
  const configured = String(import.meta.env?.VITE_API_BASE_URL || '').trim();
  return (!configured || configured.includes('PASTE_') ? DEFAULT_FUNCTIONS_BASE : configured).replace(/\/$/, '');
}

export function loadLikedServiceOptionIds() {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(LIKED_SERVICES_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveLikedServiceOptionIds(idSet) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      LIKED_SERVICES_STORAGE_KEY,
      JSON.stringify(Array.from(idSet || [])),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function mergeLikedServiceOptionIdSets(...sets) {
  const merged = new Set();
  sets.forEach((source) => {
    if (!source) return;
    const list = source instanceof Set ? Array.from(source) : Array.isArray(source) ? source : [];
    list.forEach((id) => {
      const clean = String(id || '').trim();
      if (clean) merged.add(clean);
    });
  });
  return merged;
}

export async function fetchUserLikedServiceOptionIds(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || !firebaseConfigured || !db) return new Set();
  try {
    const snap = await getDoc(doc(db, 'users', cleanUid));
    if (!snap.exists()) return new Set();
    const data = snap.data() || {};
    return mergeLikedServiceOptionIdSets(data.likedServiceOptionIds);
  } catch {
    return new Set();
  }
}

export async function saveUserLikedServiceOptionIds(uid, idSet) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || !firebaseConfigured || !db) return false;
  try {
    const ids = Array.from(mergeLikedServiceOptionIdSets(idSet)).slice(-500);
    await setDoc(
      doc(db, 'users', cleanUid),
      {
        likedServiceOptionIds: ids,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    return true;
  } catch {
    return false;
  }
}

export function mergeLikedServiceOptionIdSets(...sets) {
  const merged = new Set();
  sets.forEach((source) => {
    if (!source) return;
    const list = source instanceof Set ? Array.from(source) : Array.isArray(source) ? source : [];
    list.forEach((id) => {
      const clean = String(id || '').trim();
      if (clean) merged.add(clean);
    });
  });
  return merged;
}

export async function fetchUserLikedServiceOptionIds(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || !firebaseConfigured || !db) return new Set();
  try {
    const snap = await getDoc(doc(db, 'users', cleanUid));
    if (!snap.exists()) return new Set();
    const data = snap.data() || {};
    return mergeLikedServiceOptionIdSets(data.likedServiceOptionIds);
  } catch {
    return new Set();
  }
}

export async function saveUserLikedServiceOptionIds(uid, idSet) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || !firebaseConfigured || !db) return false;
  try {
    const ids = Array.from(mergeLikedServiceOptionIdSets(idSet)).slice(-500);
    await setDoc(
      doc(db, 'users', cleanUid),
      {
        likedServiceOptionIds: ids,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    return true;
  } catch {
    return false;
  }
}

export function loadDeviceMlProfile() {
  if (typeof window === 'undefined') return createEmptyMlProfile();
  try {
    const raw = window.localStorage.getItem(DEVICE_ML_PROFILE_STORAGE_KEY);
    if (!raw) return createEmptyMlProfile();
    const parsed = JSON.parse(raw);
    return normalizeMlProfile(parsed);
  } catch {
    return createEmptyMlProfile();
  }
}

export function saveDeviceMlProfile(profile) {
  if (typeof window === 'undefined') return;
  try {
    const normalized = normalizeMlProfile(profile);
    window.localStorage.setItem(
      DEVICE_ML_PROFILE_STORAGE_KEY,
      JSON.stringify(normalized),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function recordDeviceMlEvent(event = {}) {
  const current = loadDeviceMlProfile();
  const next = recordMlInteraction(current, event);
  saveDeviceMlProfile(next);
  return next;
}

export function loadServiceOptionNotes() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SERVICE_NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveServiceOptionNotes(notesMap) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SERVICE_NOTES_STORAGE_KEY,
      JSON.stringify(notesMap || {}),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadServiceAiChats() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SERVICE_AI_CHATS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveServiceAiChats(chatsMap) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SERVICE_AI_CHATS_STORAGE_KEY,
      JSON.stringify(chatsMap || {}),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export async function reportReelEngagement({ item, action } = {}) {
  const serviceId = String(item?.serviceId || '').trim();
  const optionId = String(item?.optionId || 'default').trim();
  const cleanAction = String(action || '').trim().toLowerCase();
  if (!serviceId || !['like', 'unlike', 'share', 'book_click'].includes(cleanAction)) {
    return null;
  }

  try {
    const response = await fetch(`${functionsBase()}/recordServiceReelEngagement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceId,
        optionId,
        action: cleanAction,
      }),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success === false) {
      return null;
    }
    return {
      statKey: String(data.statKey || buildOptionStatKey(serviceId, optionId)),
      stats: normalizeItemStats(data.stats),
    };
  } catch {
    return null;
  }
}

export async function askServiceOptionAi({ item, message, history = [] } = {}) {
  const payload = buildAskAiRequestPayload({ item, message, history });
  if (!payload.message) {
    throw new Error('Please enter a question before sending.');
  }

  const url = `${functionsBase()}/askServiceCatalogAi`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });

  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.success === false || !data.reply) {
    const err = new Error(
      data?.message || 'Service assistant could not answer right now. Please try again.',
    );
    err.code = data?.code || `http-${response.status}`;
    throw err;
  }

  return data;
}

export async function fetchServiceOptionStatsMap() {
  const map = new Map();
  if (!firebaseConfigured || !db) return map;
  try {
    const snap = await getDocs(collection(db, 'serviceOptionStats'));
    snap.forEach((docSnap) => {
      const data = docSnap.data() || {};
      const key = String(data.statKey || docSnap.id || '').trim()
        || buildOptionStatKey(data.serviceId, data.optionId);
      if (key) {
        map.set(key, normalizeItemStats(data));
      }
    });
  } catch {
    // Fallback to zero counts on transient Firestore read failures
  }
  return map;
}

export function subscribeToServiceOptionStats(onStatsMap, onError) {
  if (!firebaseConfigured || !db) {
    onStatsMap?.(new Map());
    return () => {};
  }

  return onSnapshot(
    collection(db, 'serviceOptionStats'),
    (snapshot) => {
      const map = new Map();
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() || {};
        const key = String(data.statKey || docSnap.id || '').trim()
          || buildOptionStatKey(data.serviceId, data.optionId);
        if (key) {
          map.set(key, normalizeItemStats(data));
        }
      });
      onStatsMap?.(map);
    },
    (error) => {
      onError?.(error);
    },
  );
}

export function mergeItemsWithStatsMap(items = [], statsMap = new Map()) {
  if (!Array.isArray(items) || !(statsMap instanceof Map) || statsMap.size === 0) {
    return Array.isArray(items) ? items : [];
  }
  return items.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const key = buildOptionStatKey(item.serviceId, item.optionId || 'default');
    const liveStats = key ? statsMap.get(key) : null;
    if (!liveStats) return item;
    return {
      ...item,
      stats: normalizeItemStats(liveStats),
    };
  });
}

export function subscribeToPicturedServiceOptions(onData, onError, onPublishedIds) {
  if (!firebaseConfigured || !db) {
    onData([]);
    onPublishedIds?.(new Set());
    return () => {};
  }

  let latestEntries = null;
  let latestStatsMap = new Map();

  const emitCombined = () => {
    if (!latestEntries) return;
    const baseItems = extractPicturedServiceOptions(latestEntries);
    onData(mergeItemsWithStatsMap(baseItems, latestStatsMap));
  };

  fetchServiceOptionStatsMap()
    .then((map) => {
      latestStatsMap = map;
      emitCombined();
    })
    .catch(() => {});

  const catalogQuery = query(collection(db, 'serviceCatalog'));
  return onSnapshot(
    catalogQuery,
    (snapshot) => {
      latestEntries = snapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...docSnap.data(),
      }));
      const publishedIds = new Set(
        latestEntries
          .filter((entry) => entry && entry.active !== false && entry.approved !== false)
          .map((entry) => String(entry.id || entry.serviceId || entry.catalogId || '').trim().toLowerCase())
          .filter(Boolean),
      );
      onPublishedIds?.(publishedIds);
      emitCombined();
    },
    (error) => {
      onError?.(error);
    },
  );
}

export async function fetchLiveServiceFeed({ timeoutMs = 6000 } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller && typeof window !== 'undefined'
    ? window.setTimeout(() => controller.abort(), timeoutMs)
    : null;

  try {
    const response = await fetch(`${functionsBase()}/getPublicServiceFeed`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success === false || !Array.isArray(data.items)) {
      throw new Error(data?.message || 'Unable to load live feed pricing.');
    }

    const items = data.items
      .filter((item) => item && typeof item === 'object' && item.imageUrl && item.title)
      .map((item) => ({
        ...item,
        stats: normalizeItemStats(item.stats),
        whatsappUrl: item.whatsappUrl || buildWhatsAppOptionBookingUrl(item),
      }));

    return {
      items,
      generatedAtMs: Number(data.generatedAtMs || Date.now()),
    };
  } finally {
    if (timer && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
  }
}

export async function createFeedBookingLock(item, { timeoutMs = 2500 } = {}) {
  const fallbackUrl = item?.whatsappUrl || buildWhatsAppOptionBookingUrl(item || {});
  const serviceId = String(item?.serviceId || '').trim();
  if (!serviceId) {
    return { locked: false, whatsappUrl: fallbackUrl };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller && typeof window !== 'undefined'
    ? window.setTimeout(() => controller.abort(), timeoutMs)
    : null;

  try {
    const webAffinities = buildCompactWebAffinitiesForLock(loadDeviceMlProfile());
    const response = await fetch(`${functionsBase()}/createWebFeedBookingLock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceId,
        selectedOptionId: String(item?.optionId || '').trim(),
        structuredAnswers: item?.structuredAnswers && typeof item.structuredAnswers === 'object'
          ? item.structuredAnswers
          : {},
        ...(webAffinities ? { webAffinities } : {}),
      }),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = await response.json().catch(() => null);
    const isExplicitUnavailable = data?.code === 'service-unavailable'
      || (!response.ok && (response.status === 404 || response.status === 400));
    if (isExplicitUnavailable) {
      return {
        locked: false,
        unavailable: true,
        code: String(data?.code || 'service-unavailable'),
        message: String(
          data?.message || 'This service is currently unpublished and unavailable to book.',
        ),
        whatsappUrl: '',
      };
    }
    if (!response.ok || !data || data.success === false || !data.whatsappUrl) {
      return { locked: false, whatsappUrl: fallbackUrl };
    }
    return {
      locked: true,
      lockCode: String(data.lockCode || '').trim(),
      expiresAtMs: Number(data.expiresAtMs || 0),
      quote: data.quote || null,
      whatsappUrl: String(data.whatsappUrl),
    };
  } catch {
    return { locked: false, whatsappUrl: fallbackUrl };
  } finally {
    if (timer && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
  }
}
