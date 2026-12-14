import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  signInWithCustomToken,
  signOut,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

export const BAKAYISE_PRODUCT_ID = 'bakayise-uncedo-admin';
export const BAKAYISE_ACCOUNT_URL = 'https://bakayise.com/account';
export const BAKAYISE_CALLBACK_PATH = '/auth/bakayise/callback';

const CENTRAL_APP_NAME = 'bakayise-central-account';
const PENDING_HANDOFF_KEY = 'uncedo_bakayise_broker_handoff_v1';
const connectedProductSessions = new Set();
const connectingProductSessions = new Map();
const attemptedProductSessions = new Map();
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

export function startBakayiseBrokerSignIn({ action = 'signin', returnTo = '/account', phoneNumber = '' } = {}) {
  const normalizedAction = action === 'signup' ? 'signup' : 'signin';
  const state = randomState();
  writePendingHandoff({
    productId: BAKAYISE_PRODUCT_ID,
    action: normalizedAction,
    state,
    returnTo: safeReturnTo(returnTo),
    phoneNumber: normalizedAction === 'signup' ? String(phoneNumber || '').trim().slice(0, 32) : '',
    createdAtMs: Date.now(),
  });
  const url = new URL(BAKAYISE_ACCOUNT_URL);
  url.searchParams.set('product', BAKAYISE_PRODUCT_ID);
  url.searchParams.set('state', state);
  url.searchParams.set('origin', window.location.origin);
  url.searchParams.set('intent', normalizedAction);
  window.location.assign(url.toString());
}

export function autoConnectBakayiseIdentity({ auth, user } = {}) {
  if (!auth?.currentUser || !user?.uid || auth.currentUser.uid !== user.uid
    || !user.email || !user.emailVerified || connectedProductSessions.has(user.uid)) {
    return { connected: false, warning: '' };
  }
  if (connectingProductSessions.has(user.uid)) return { connected: false, warning: '' };
  const now = Date.now();
  if (now - (attemptedProductSessions.get(user.uid) || 0) < 10_000) return { connected: false, warning: '' };
  attemptedProductSessions.set(user.uid, now);

  const task = (async () => {
    try {
      const productIdToken = await user.getIdToken(true);
      const result = await httpsCallable(getCentralFunctions(), 'connectAuthenticatedProductSession')({
        productId: BAKAYISE_PRODUCT_ID,
        productIdToken,
      });
      if (result.data?.connected) connectedProductSessions.add(user.uid);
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

  const existingProductUid = String(auth.currentUser?.uid || '');
  const existingProductIdToken = auth.currentUser ? await auth.currentUser.getIdToken(true) : '';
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
  const customToken = String(response.data?.customToken || '');
  if (customToken.length < 32) throw new Error('The shared account handoff did not return a valid Uncedo session.');
  if (existingProductUid && readCustomTokenUid(customToken) !== existingProductUid) {
    throw new Error('The account handoff could not verify that your existing Uncedo account is preserved. Your session was not changed.');
  }
  const credential = await signInWithCustomToken(auth, customToken);
  const tokenResult = await credential.user.getIdTokenResult(true);
  return {
    kind: 'signed-in',
    user: credential.user,
    action: pending.action === 'signup' ? 'signup' : 'signin',
    returnTo: pending.returnTo,
    phoneNumber: pending.phoneNumber || '',
    identityDefaults: readIdentityDefaults(tokenResult.claims || {}),
  };
}
