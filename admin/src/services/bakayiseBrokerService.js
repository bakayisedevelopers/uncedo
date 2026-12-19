import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithCustomToken,
  signOut,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { waitForAuthReady } from './authStateReady.js';

export const BAKAYISE_PRODUCT_ID = 'bakayise-uncedo-admin';
export const BAKAYISE_ACCOUNT_URL = 'https://bakayise.com/account';
export const BAKAYISE_CALLBACK_PATH = '/auth/bakayise/callback';

const CENTRAL_APP_NAME = 'bakayise-central-account';
const PENDING_HANDOFF_KEY = 'uncedo_bakayise_broker_handoff_v1';
const PENDING_LINK_KEY = 'uncedo_admin_bakayise_link_required_v1';
// Central's link callable requires both fresh sign-ins (15 minutes max).
const LINK_SESSION_MAX_AGE_MS = 14 * 60 * 1000;
const connectedProductSessions = new Set();
const connectingProductSessions = new Map();
const attemptedProductSessions = new Map();
let autoConnectSuppressed = false;
const CENTRAL_CONFIG = {
  apiKey: import.meta.env.VITE_BAKAYISE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_BAKAYISE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_BAKAYISE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_BAKAYISE_FIREBASE_APP_ID,
};

function getCentralApp() {
  if (!Object.values(CENTRAL_CONFIG).every((value) => typeof value === 'string' && value.trim())) {
    throw new Error('Shared account access is not configured in this environment.');
  }
  if (CENTRAL_CONFIG.projectId !== 'bakayise-company') {
    throw new Error('Bakayise account configuration must point to the bakayise-company Firebase project.');
  }
  const app = getApps().find((candidate) => candidate.name === CENTRAL_APP_NAME)
    || initializeApp(CENTRAL_CONFIG, CENTRAL_APP_NAME);
  if (app.options.projectId !== 'bakayise-company' || app.options.apiKey !== CENTRAL_CONFIG.apiKey) {
    throw new Error('The Bakayise account app is not connected to the expected central Firebase project.');
  }
  return app;
}

function getCentralFunctions() {
  return getFunctions(getCentralApp(), 'us-central1');
}

export function isBakayiseBrokerConfigured() {
  return Object.values(CENTRAL_CONFIG).every((value) => typeof value === 'string' && value.trim())
    && CENTRAL_CONFIG.projectId === 'bakayise-company';
}

export function setBakayiseAutoConnectSuppressed(suppressed) {
  autoConnectSuppressed = Boolean(suppressed);
}

function randomState() {
  const bytes = new Uint8Array(32);
  if (!globalThis.crypto?.getRandomValues) throw new Error('Secure sign-in is unavailable in this browser.');
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

function writePendingHandoff(value) {
  window.sessionStorage.setItem(PENDING_HANDOFF_KEY, JSON.stringify(value));
}

function readPendingHandoff() {
  try {
    const raw = window.sessionStorage.getItem(PENDING_HANDOFF_KEY);
    const value = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== 'object' || !/^[a-f0-9]{64}$/.test(String(value.state || ''))) return null;
    const age = Date.now() - Number(value.createdAtMs || 0);
    if (!Number.isFinite(age) || age < 0 || age > 30 * 60 * 1000) return null;
    return value;
  } catch {
    return null;
  }
}

function clearPendingHandoff() {
  try { window.sessionStorage.removeItem(PENDING_HANDOFF_KEY); } catch { /* private browsing */ }
}

function safeReturnTo(value = '/account') {
  const target = String(value || '/account').trim();
  return target.startsWith('/') && !target.startsWith('//') && !target.startsWith(BAKAYISE_CALLBACK_PATH)
    ? target
    : '/account';
}

function getProductAuth() {
  const productApp = getApps().find((candidate) => candidate.name === '[DEFAULT]');
  return productApp ? getAuth(productApp) : null;
}

export function startBakayiseBrokerSignIn({ action = 'signin', returnTo = '/account', phoneNumber = '', migration = false, productUser = null, switchAccount = false } = {}) {
  const normalizedAction = action === 'signup' ? 'signup' : 'signin';
  const migrationUid = migration ? String(productUser?.uid || '') : '';
  if (migration && (!migrationUid || getProductAuth()?.currentUser?.uid !== migrationUid)) {
    throw new Error('Sign in to your existing Uncedo Admin account before starting its Bakayise migration.');
  }
  const state = randomState();
  writePendingHandoff({
    productId: BAKAYISE_PRODUCT_ID,
    action: normalizedAction,
    state,
    returnTo: safeReturnTo(returnTo),
    phoneNumber: normalizedAction === 'signup' ? String(phoneNumber || '').trim().slice(0, 32) : '',
    ...(migration ? { migration: true, productUid: migrationUid } : {}),
    ...(switchAccount && !migration ? { switchAccount: true } : {}),
    createdAtMs: Date.now(),
  });
  const url = new URL(BAKAYISE_ACCOUNT_URL);
  url.searchParams.set('product', BAKAYISE_PRODUCT_ID);
  url.searchParams.set('state', state);
  url.searchParams.set('origin', window.location.origin);
  url.searchParams.set('intent', normalizedAction);
  if (migration) url.searchParams.set('migration', '1');
  if (switchAccount && !migration) url.searchParams.set('switchAccount', '1');
  window.location.assign(url.toString());
}

export function autoConnectBakayiseIdentity({ auth, user } = {}) {
  if (autoConnectSuppressed || !auth?.currentUser || !user?.uid || auth.currentUser.uid !== user.uid
    || !user.email || connectedProductSessions.has(user.uid)) {
    return { connected: false, warning: '' };
  }
  if (connectingProductSessions.has(user.uid)) return { connected: false, warning: '' };
  const now = Date.now();
  if (now - (attemptedProductSessions.get(user.uid) || 0) < 10_000) return { connected: false, warning: '' };
  attemptedProductSessions.set(user.uid, now);

  const task = (async () => {
    try {
      const tokenResult = await user.getIdTokenResult(true);
      const linkedCentralUid = String(tokenResult.claims?.bakayiseUid || '');
      const googleVerified = tokenResult.claims?.firebase?.sign_in_provider === 'google.com';
      if (!user.emailVerified && !googleVerified) return;
      const centralAuth = getAuth(getCentralApp());
      const centralUser = centralAuth.currentUser;
      if (!linkedCentralUid && !centralUser) return;
      if (linkedCentralUid && centralUser && centralUser.uid !== linkedCentralUid) return;
      if (!linkedCentralUid && centralUser
        && String(centralUser.email || '').trim().toLowerCase() !== String(user.email || '').trim().toLowerCase()) return;
      const productIdToken = await user.getIdToken(true);
      const callableName = linkedCentralUid ? 'connectAuthenticatedProductSession' : 'linkAuthenticatedProductAccount';
      const result = await httpsCallable(getCentralFunctions(), callableName)({
        productId: BAKAYISE_PRODUCT_ID,
        productIdToken,
      });
      if (!result.data?.connected) return;
      if (result.data.centralCustomToken) {
        const linkedCentral = await signInWithCustomToken(centralAuth, result.data.centralCustomToken);
        const expectedCentralUid = String(result.data.centralUid || linkedCentralUid || centralUser?.uid || '');
        if (!expectedCentralUid || linkedCentral.user.uid !== expectedCentralUid) return;
      }
      if (result.data.customToken) {
        const linkedProduct = await signInWithCustomToken(auth, result.data.customToken);
        if (linkedProduct.user.uid !== user.uid) return;
      }
      connectedProductSessions.add(user.uid);
    } catch {
      // Background migration errors must not interrupt the admin session.
    }
  })().finally(() => connectingProductSessions.delete(user.uid));
  connectingProductSessions.set(user.uid, task);
  return { connected: false, warning: '' };
}

export async function signOutBakayiseIdentity() {
  try { await signOut(getAuth(getCentralApp())); } catch { /* Product sign-out should still complete. */ }
}

function clearCallbackUrl() {
  window.history.replaceState(window.history.state, '', BAKAYISE_CALLBACK_PATH);
}

function readIdentityDefaults(claims = {}) {
  return {
    email: String(claims.bakayiseEmail || '').trim().slice(0, 254),
    displayName: String(claims.bakayiseDisplayName || '').trim().slice(0, 120),
  };
}

function readCustomTokenUid(token) {
  try {
    const payloadPart = String(token || '').split('.')[1];
    if (!payloadPart) return '';
    const base64 = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const binary = globalThis.atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return typeof payload.uid === 'string' ? payload.uid : '';
  } catch {
    return '';
  }
}

function savePendingProductLink(value) {
  window.sessionStorage.setItem(PENDING_LINK_KEY, JSON.stringify(value));
}

export function readPendingBakayiseProductLink() {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(PENDING_LINK_KEY) || 'null');
    const age = Date.now() - Number(value?.createdAtMs || 0);
    if (!value || value.productId !== BAKAYISE_PRODUCT_ID
      || !Number.isFinite(age) || age < 0 || age > LINK_SESSION_MAX_AGE_MS) return null;
    return {
      email: String(value.email || '').trim().toLowerCase().slice(0, 254),
      centralUid: String(value.centralUid || '').trim().slice(0, 128),
      returnTo: safeReturnTo(value.returnTo),
    };
  } catch {
    return null;
  }
}

export function clearPendingBakayiseProductLink() {
  try { window.sessionStorage.removeItem(PENDING_LINK_KEY); } catch { /* private browsing */ }
}

let callbackPromise = null;

export function completeBakayiseBrokerCallback({ auth } = {}) {
  if (!callbackPromise) callbackPromise = completeCallbackOnce({ auth });
  return callbackPromise;
}

async function completeCallbackOnce({ auth } = {}) {
  const url = new URL(window.location.href);
  const code = String(url.searchParams.get('code') || '');
  const returnedState = String(url.searchParams.get('state') || '');
  const brokerError = String(url.searchParams.get('error_description') || url.searchParams.get('error') || '');
  clearCallbackUrl();
  const pending = readPendingHandoff();

  if (brokerError) {
    clearPendingHandoff();
    throw new Error('Shared account access was cancelled or could not be completed. Your Uncedo account was not changed.');
  }
  if (!code || code.length > 4096 || !returnedState || !pending || pending.productId !== BAKAYISE_PRODUCT_ID || pending.state !== returnedState) {
    clearPendingHandoff();
    throw new Error('The account handoff could not be verified. Start again from the Uncedo admin site.');
  }
  if (!auth) {
    clearPendingHandoff();
    throw new Error('Product sign-in is not available in this environment.');
  }

  if (pending.migration === true) {
    try {
      await waitForAuthReady(auth, onAuthStateChanged);
    } catch {
      clearPendingHandoff();
      throw new Error('Uncedo could not restore the existing admin session. Sign in to the original account and retry.');
    }
  }

  if (pending.migration === true
    && (!pending.productUid || String(auth.currentUser?.uid || '') !== String(pending.productUid))) {
    clearPendingHandoff();
    throw new Error('The Uncedo Admin account changed during migration. Sign back in to the original account and retry.');
  }

  const existingProductUid = String(auth.currentUser?.uid || '');
  const existingProductIdToken = auth.currentUser && pending.switchAccount !== true ? await auth.currentUser.getIdToken(true) : '';
  if (String(auth.currentUser?.uid || '') !== existingProductUid) {
    clearPendingHandoff();
    throw new Error('Your Uncedo account changed during the account handoff. Start again so the existing account stays connected.');
  }
  clearPendingHandoff();
  const exchange = httpsCallable(getCentralFunctions(), 'exchangeProductSignIn');
  const response = await exchange({
    productId: BAKAYISE_PRODUCT_ID,
    code,
    ...(existingProductIdToken ? { existingProductIdToken } : {}),
  });
  if (response.data?.linkRequired === true) {
    const centralCustomToken = String(response.data?.centralCustomToken || '');
    const centralUid = String(response.data?.centralUid || '');
    if (centralCustomToken.length < 32 || !centralUid || readCustomTokenUid(centralCustomToken) !== centralUid) {
      throw new Error('Bakayise confirmed the account but could not verify its shared session. Start sign-in again.');
    }
    const centralAuth = getAuth(getCentralApp());
    const centralCredential = await signInWithCustomToken(centralAuth, centralCustomToken);
    const centralToken = await centralCredential.user.getIdTokenResult(true);
    const centralEmail = String(centralCredential.user.email || centralToken.claims?.email || '').trim().toLowerCase();
    if (centralCredential.user.uid !== centralUid || !centralCredential.user.emailVerified || !centralEmail) {
      await signOut(centralAuth).catch(() => null);
      throw new Error('The Bakayise account must have a verified email before it can be connected to an existing Uncedo Admin account.');
    }
    savePendingProductLink({
      productId: BAKAYISE_PRODUCT_ID,
      email: centralEmail,
      centralUid,
      returnTo: pending.returnTo,
      createdAtMs: Date.now(),
    });
    return {
      kind: 'link-required',
      email: centralEmail,
      returnTo: pending.returnTo,
    };
  }
  const customToken = String(response.data?.customToken || '');
  if (customToken.length < 32) throw new Error('The shared account handoff did not return a valid Uncedo session.');
  const returnedProductUid = readCustomTokenUid(customToken);
  if (!returnedProductUid || (existingProductUid && pending.switchAccount !== true && returnedProductUid !== existingProductUid)) {
    throw new Error('The account handoff could not verify that your existing Uncedo account is preserved. Your session was not changed.');
  }
  const credential = await signInWithCustomToken(auth, customToken);
  const tokenResult = await credential.user.getIdTokenResult(true);
  return {
    kind: 'signed-in',
    user: credential.user,
    migration: pending.migration === true,
    action: pending.action === 'signup' ? 'signup' : 'signin',
    returnTo: pending.returnTo,
    phoneNumber: pending.phoneNumber || '',
    identityDefaults: readIdentityDefaults(tokenResult.claims || {}),
  };
}

export async function connectExistingAdminAccountToBakayise({ auth, user } = {}) {
  const pendingLink = readPendingBakayiseProductLink();
  if (!pendingLink) throw new Error('The account connection request expired. Start again from Uncedo Admin.');
  if (!auth?.currentUser || !user?.uid || auth.currentUser.uid !== user.uid) {
    throw new Error('The Uncedo Admin session changed. Sign in to the existing account again.');
  }
  const centralAuth = getAuth(getCentralApp());
  const centralUser = centralAuth.currentUser;
  if (!centralUser || !centralUser.emailVerified || centralUser.uid !== pendingLink.centralUid) {
    throw new Error('Your verified Bakayise session expired. Start the connection again from Uncedo Admin.');
  }
  const centralEmail = String(centralUser.email || '').trim().toLowerCase();
  const productEmail = String(user.email || '').trim().toLowerCase();
  if (!centralEmail || centralEmail !== pendingLink.email || productEmail !== pendingLink.email) {
    throw new Error('Sign in to the existing Uncedo Admin account with the same verified email as your Bakayise account. No accounts were linked.');
  }
  await user.reload();
  if (!user.emailVerified) {
    await sendEmailVerification(user);
    throw new Error('We sent a verification email to your existing Uncedo Admin address. Verify it, then sign in here again to connect the account.');
  }

  await centralUser.getIdToken(true);
  const productIdToken = await user.getIdToken(true);
  const response = await httpsCallable(getCentralFunctions(), 'linkAuthenticatedProductAccount')({
    productId: BAKAYISE_PRODUCT_ID,
    productIdToken,
  });
  const customToken = String(response.data?.customToken || '');
  if (customToken.length < 32 || readCustomTokenUid(customToken) !== user.uid) {
    throw new Error('Bakayise could not confirm the existing Uncedo Admin profile. The local session was not changed.');
  }
  if (centralAuth.currentUser?.uid !== centralUser.uid || auth.currentUser?.uid !== user.uid) {
    throw new Error('An account changed during linking. Start again so both accounts can be verified together.');
  }
  const credential = await signInWithCustomToken(auth, customToken);
  clearPendingBakayiseProductLink();
  connectedProductSessions.add(user.uid);
  const tokenResult = await credential.user.getIdTokenResult(true);
  return {
    user: credential.user,
    identityDefaults: readIdentityDefaults(tokenResult.claims || {}),
    returnTo: pendingLink.returnTo,
  };
}
