import { getFunctions, httpsCallable } from 'firebase/functions';
import { auth } from '../firebase/config';
import { DEVICE_ML_PROFILE_STORAGE_KEY } from './serviceCatalogModel';
import { buildCompactWebAffinitiesForLock, normalizeMlProfile, recordMlInteraction, sanitizeKeySegment, variationContext } from './feedRecommendationEngine';

const prefix = 'uncedo.preference.event.';
const maxPending = 96;
const uidNow = () => auth?.currentUser?.uid || '';
const profileKey = uid => uid ? DEVICE_ML_PROFILE_STORAGE_KEY + '.' + uid : DEVICE_ML_PROFILE_STORAGE_KEY;
const queuePrefix = uid => prefix + (uid ? 'user.' + encodeURIComponent(uid) : 'guest') + '.';
const running = new Map();
let timer;

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

export function loadDeviceMlProfile() {
  return normalizeMlProfile(read(profileKey(uidNow())));
}

function save(profile, uid) {
  try { localStorage.setItem(profileKey(uid), JSON.stringify(profile)); } catch { /* Storage is optional. */ }
}

export function saveDeviceMlProfile(profile) {
  save(normalizeMlProfile(profile), uidNow());
}

function pending(uid) {
  const cutoff = Date.now() - 30 * 86400000;
  return Object.keys(localStorage).filter(k => k.startsWith(queuePrefix(uid)))
    .map(key => ({ key, event: read(key) })).filter(row => {
      if (row.event?.id && row.event.timestampMs >= cutoff) return true;
      localStorage.removeItem(row.key);
      return false;
    })
    .sort((a, b) => a.event.timestampMs - b.event.timestampMs);
}

// Earlier releases kept only summary scores. Import that baseline once,
// then replay newer service events by ID.
function preserveLegacyPreferences() {
  const raw = read(profileKey(''));
  if (raw?.version !== 1) return;
  const compact = buildCompactWebAffinitiesForLock(raw);
  if (compact) {
    const event = { id: crypto.randomUUID(), type: 'guest_preferences', timestampMs: Date.now(),
      categoryScores: compact.categoryScores, serviceScores: compact.serviceScores };
    localStorage.setItem(queuePrefix('') + event.id, JSON.stringify(event));
  }
  save(normalizeMlProfile(raw), '');
}

function schedule(uid, delay) {
  clearTimeout(timer);
  if (uid) timer = setTimeout(() => syncWebPreferences(uid), delay);
}

export function recordDeviceMlEvent(event) {
  const uid = uidNow();
  if (!uid) {
    try { preserveLegacyPreferences(); } catch { /* Device storage can be disabled. */ }
  }
  const next = recordMlInteraction(loadDeviceMlProfile(), event);
  save(next, uid);
  if (!event.serviceId) return next;
  try {
    const entry = {
      id: crypto.randomUUID(), type: event.type, timestampMs: Date.now(),
      serviceId: sanitizeKeySegment(event.serviceId, ''), categoryId: sanitizeKeySegment(event.categoryId, ''),
      optionId: sanitizeKeySegment(event.optionId, ''), ...variationContext(event),
      dwellMs: event.dwellMs || 0, priceValue: event.priceValue || 0,
    };
    if (!entry.serviceId) return next;
    localStorage.setItem(queuePrefix(uid) + entry.id, JSON.stringify(entry));
    for (const stale of pending(uid).slice(0, -maxPending)) localStorage.removeItem(stale.key);
    schedule(uid, 1000);
  } catch { /* Continue ranking locally when storage is unavailable. */ }
  return next;
}

async function flush(uid) {
  const sync = httpsCallable(getFunctions(auth.app), 'syncWebRecommendationProfile', { timeout: 7000 });
  try {
    preserveLegacyPreferences();
    // Claim this browser's recent anonymous events exactly once on login.
    const guest = pending('');
    if (guest.length && !read(profileKey(uid))) save(normalizeMlProfile(read(profileKey(''))), uid);
    for (const { key, event } of guest) {
      localStorage.setItem(queuePrefix(uid) + event.id, JSON.stringify(event));
      localStorage.removeItem(key);
    }
    localStorage.removeItem(profileKey(''));
    do {
      if (uidNow() !== uid) return;
      const batch = pending(uid).slice(0, 24);
      const { data } = await sync({ events: batch.map(row => row.event) });
      if (uidNow() !== uid) return;
      for (const row of batch) localStorage.removeItem(row.key);
      const queued = pending(uid);
      save(queued.reduce((p, row) => recordMlInteraction(p, row.event), data.profile), uid);
      if (!queued.length) return;
    } while (uidNow() === uid);
  } catch {
    if (uidNow() === uid) schedule(uid, 60000);
  }
}

export function syncWebPreferences(uid) {
  if (!uid || uid !== uidNow()) return Promise.resolve();
  if (!running.has(uid)) {
    const run = () => uidNow() === uid ? flush(uid) : undefined;
    const task = navigator.locks ? navigator.locks.request('uncedo.preference.sync', run) : run();
    running.set(uid, Promise.resolve(task).finally(() => running.delete(uid)));
  }
  return running.get(uid);
}
