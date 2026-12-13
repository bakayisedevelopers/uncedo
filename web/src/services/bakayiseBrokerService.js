import { getApps, initializeApp } from 'firebase/app';
import { signInWithCustomToken, signOut } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

export const BAKAYISE_PRODUCT_ID = 'bakayise-uncedo';
export const BAKAYISE_ACCOUNT_URL = 'https://bakayise.com/account';
export const BAKAYISE_CALLBACK_PATH = '/auth/bakayise/callback';

const CENTRAL_APP_NAME = 'bakayise-central-account';
const PENDING_HANDOFF_KEY = 'uncedo_bakayise_broker_handoff_v1';
const CENTRAL_CONFIG = {
  apiKey: import.meta.env.VITE_BAKAYISE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_BAKAYISE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_BAKAYISE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_BAKAYISE_FIREBASE_APP_ID,
};

function getCentralFunctions() {
  const required = Object.values(CENTRAL_CONFIG);
  if (!required.every((value) => typeof value === 'string' && value.trim())) {
    throw new Error('Bakayise account sign-in is not configured in this environment.');
  }
  if (CENTRAL_CONFIG.projectId !== 'bakayise-company') {
    throw new Error('Bakayise account configuration must point to the bakayise-company Firebase project.');
  }
  const centralApp = getApps().find((app) => app.name === CENTRAL_APP_NAME)
    || initializeApp(CENTRAL_CONFIG, CENTRAL_APP_NAME);
  if (centralApp.options.projectId !== 'bakayise-company' || centralApp.options.apiKey !== CENTRAL_CONFIG.apiKey) {
    throw new Error('The Bakayise account app is not connected to the expected central Firebase project.');
  }
  return getFunctions(centralApp, 'us-central1');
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
    if (!value || typeof value !== 'object') return null;
    if (Date.now() - Number(value.createdAtMs || 0) > 10 * 60 * 1000) return null;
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
  const state = randomState();
  writePendingHandoff({
    productId: BAKAYISE_PRODUCT_ID,
    action: action === 'signup' ? 'signup' : 'signin',
    state,
    returnTo: safeReturnTo(returnTo),
    phoneNumber: action === 'signup' ? String(phoneNumber || '').trim().slice(0, 32) : '',
    createdAtMs: Date.now(),
  });
  const url = new URL(BAKAYISE_ACCOUNT_URL);
  url.searchParams.set('product', BAKAYISE_PRODUCT_ID);
  url.searchParams.set('state', state);
  window.location.assign(url.toString());
}

export async function startBakayiseProductLink({ auth, user } = {}) {
  if (!auth?.currentUser || !user?.uid || auth.currentUser.uid !== user.uid) {
    throw new Error('Sign in to the Uncedo customer account you want to keep before linking Bakayise.');
  }
  const state = randomState();
  const pending = {
    productId: BAKAYISE_PRODUCT_ID,
    action: 'link',
    state,
    uid: user.uid,
    returnTo: '/account',
    createdAtMs: Date.now(),
  };
  writePendingHandoff(pending);
  try {
    const legacyIdToken = await user.getIdToken(true);
    if (auth.currentUser?.uid !== user.uid) throw new Error('The Uncedo account changed during verification. Sign in again before linking.');
    const call = httpsCallable(getCentralFunctions(), 'startProductLink');
    const response = await call({ productId: BAKAYISE_PRODUCT_ID, legacyIdToken });
    const linkCode = String(response.data?.linkCode || '').trim();
    if (!linkCode) throw new Error('Bakayise did not return a valid account-link code. Try again later.');
    const handoff = new URL(BAKAYISE_ACCOUNT_URL);
    handoff.hash = new URLSearchParams({ linkCode, state }).toString();
    window.location.assign(handoff.toString());
  } catch (error) {
    clearPendingHandoff();
    if (String(error?.code || '').includes('failed-precondition')) {
      throw new Error('Bakayise linking is not set up for Uncedo yet. Your Uncedo account and data are unchanged.');
    }
    throw error;
  }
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

function customTokenUid(customToken = '') {
  try {
    const payload = String(customToken).split('.')[1];
    if (!payload) return '';
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(globalThis.atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')));
    return String(parsed.uid || parsed.sub || '');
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

  if (!code && pending?.action === 'link' && returnedState && returnedState === pending.state && !brokerError) {
    clearPendingHandoff();
    return { kind: 'link-return', uid: pending.uid, returnTo: pending.returnTo };
  }
  if (brokerError) {
    clearPendingHandoff();
    throw new Error('Bakayise sign-in was cancelled or could not be completed. Your Uncedo account was not changed.');
  }
  if (!code || !returnedState || !pending || pending.productId !== BAKAYISE_PRODUCT_ID || pending.state !== returnedState) {
    clearPendingHandoff();
    throw new Error('The Bakayise sign-in response could not be verified. Start again from Uncedo.');
  }
  if (!auth) {
    clearPendingHandoff();
    throw new Error('Uncedo sign-in is not available in this environment.');
  }
  const previousUid = auth.currentUser?.uid || '';
  if (pending.action === 'signup' && previousUid) {
    clearPendingHandoff();
    throw new Error('An Uncedo account is already signed in. Link Bakayise to that account before creating another Uncedo account.');
  }

  clearPendingHandoff();
  const call = httpsCallable(getCentralFunctions(), 'exchangeProductSignIn');
  const response = await call({ productId: BAKAYISE_PRODUCT_ID, code });
  let customToken = String(response.data?.customToken || '');
  if (!customToken) throw new Error('Bakayise did not return a valid Uncedo sign-in session.');
  const tokenUid = customTokenUid(customToken);
  if ((pending.action === 'link' && tokenUid && tokenUid !== pending.uid)
    || (pending.action === 'signin' && previousUid && tokenUid && tokenUid !== previousUid)) {
    customToken = '';
    throw new Error('Bakayise returned a different Uncedo account. No accounts or records were merged. Sign in to the existing account and use the link path.');
  }
  try {
    const credential = await signInWithCustomToken(auth, customToken);
    if (pending.action === 'link' && credential.user.uid !== pending.uid) {
      await signOut(auth).catch(() => null);
      throw new Error('The linked sign-in did not preserve the original Uncedo account ID. No data was merged. Contact Uncedo support.');
    }
    const tokenResult = await credential.user.getIdTokenResult(true);
    return {
      kind: 'signed-in',
      user: credential.user,
      action: pending.action,
      returnTo: pending.returnTo,
      phoneNumber: pending.phoneNumber || '',
      identityDefaults: readIdentityDefaults(tokenResult.claims || {}),
    };
  } finally {
    customToken = '';
  }
}
