import { getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  sendEmailVerification,
  setPersistence,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithCustomToken,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

export const BAKAYISE_PRODUCT_ID = 'bakayise-uncedo-helpers';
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

function getCentralApp() {
  if (!Object.values(CENTRAL_CONFIG).every((value) => typeof value === 'string' && value.trim())) {
    throw new Error('Bakayise account sign-in is not configured in this environment.');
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

function connectionWarning(error) {
  const code = String(error?.code || '');
  if (code === 'auth/email-already-in-use' || code === 'auth/account-exists-with-different-credential') {
    return 'Your product sign-in succeeded, but your Bakayise account uses a different sign-in method or password. Your product account is unchanged; sign in to Bakayise with its existing method to connect it.';
  }
  if (code === 'functions/already-exists') {
    return 'Your product sign-in succeeded, but this product account is already connected to another Bakayise identity. No records were merged. Contact support to resolve the account connection.';
  }
  return 'Your product sign-in succeeded, but Bakayise could not connect the account yet. Your product account and access are unchanged.';
}

export async function autoConnectBakayiseIdentity({ auth, user, email = '', password = '', googleCredential = null } = {}) {
  try {
    if (!auth?.currentUser || !user?.uid || auth.currentUser.uid !== user.uid) {
      throw new Error('The current product account could not be confirmed.');
    }
    const centralAuth = getAuth(getCentralApp());
    await setPersistence(centralAuth, browserLocalPersistence);
    if (googleCredential) {
      await signInWithCredential(centralAuth, googleCredential);
    } else {
      if (!String(email || '').trim() || !password) throw new Error('The current sign-in credential is unavailable.');
      try {
        await signInWithEmailAndPassword(centralAuth, String(email).trim(), password);
      } catch (signInError) {
        const code = String(signInError?.code || '');
        if (!['auth/user-not-found', 'auth/invalid-credential'].includes(code)) throw signInError;
        const created = await createUserWithEmailAndPassword(centralAuth, String(email).trim(), password);
        if (user.displayName?.trim()) await updateProfile(created.user, { displayName: user.displayName.trim() });
        await sendEmailVerification(created.user).catch(() => null);
      }
    }
    const centralUser = centralAuth.currentUser;
    if (!centralUser?.email || centralUser.email.trim().toLowerCase() !== String(user.email || '').trim().toLowerCase()) {
      throw new Error('The signed-in product and Bakayise identities do not match.');
    }
    const productIdToken = await user.getIdToken(true);
    await httpsCallable(getCentralFunctions(), 'linkAuthenticatedProductAccount')({
      productId: BAKAYISE_PRODUCT_ID,
      productIdToken,
    });
    return { connected: true, warning: '' };
  } catch (error) {
    console.warn('Bakayise account connection did not complete.', error);
    return { connected: false, warning: connectionWarning(error) };
  }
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
    throw new Error('Bakayise sign-in was cancelled or could not be completed. Your product account was not changed.');
  }
  if (!code || code.length > 4096 || !returnedState || !pending || pending.productId !== BAKAYISE_PRODUCT_ID || pending.state !== returnedState) {
    clearPendingHandoff();
    throw new Error('The Bakayise sign-in response could not be verified. Start again from the product sign-in page.');
  }
  if (!auth) {
    clearPendingHandoff();
    throw new Error('Product sign-in is not available in this environment.');
  }

  const existingProductUid = String(auth.currentUser?.uid || '');
  const existingProductIdToken = auth.currentUser ? await auth.currentUser.getIdToken(true) : '';
  if (String(auth.currentUser?.uid || '') !== existingProductUid) {
    clearPendingHandoff();
    throw new Error('Your Uncedo account changed during Bakayise sign-in. Start again so the existing account stays connected.');
  }
  clearPendingHandoff();
  const exchange = httpsCallable(getCentralFunctions(), 'exchangeProductSignIn');
  const response = await exchange({
    productId: BAKAYISE_PRODUCT_ID,
    code,
    ...(existingProductIdToken ? { existingProductIdToken } : {}),
  });
  const customToken = String(response.data?.customToken || '');
  if (customToken.length < 32) throw new Error('Bakayise did not return a valid product sign-in session.');
  if (existingProductUid && readCustomTokenUid(customToken) !== existingProductUid) {
    throw new Error('Bakayise could not verify that this sign-in preserves your existing Uncedo account. Your session was not changed.');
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
