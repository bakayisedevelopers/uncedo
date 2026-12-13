import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  reauthenticateWithPopup,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { autoConnectBakayiseIdentity, signOutBakayiseIdentity } from './bakayiseBrokerService';
import { auth, db, firebaseConfigured } from '../firebase/config';

export async function requireExistingCustomerProfile(firebaseUser) {
  const saved = await getDoc(doc(db, 'users', firebaseUser.uid));
  if (!saved.exists()) {
    const error = new Error('No existing Uncedo customer profile was found for this account. Contact Uncedo support for account recovery.');
    error.code = 'uncedo/customer-profile-missing';
    throw error;
  }
  const profile = saved.data() || {};
  if (hasHelperRole(profile)) {
    const error = new Error('This is a helper account. Sign in through Uncedo Helpers.');
    error.code = 'uncedo/helper-account';
    throw error;
  }
  return { uid: firebaseUser.uid, ...profile };
}

function requireFirebase() {
  if (!firebaseConfigured || !auth || !db) {
    throw new Error('Customer sign-in is not configured yet. Please contact Uncedo support.');
  }
}

function hasHelperRole(profile = {}) {
  const roles = [profile.role, profile.activeRole, ...(Array.isArray(profile.roles) ? profile.roles : [])]
    .map((value) => String(value || '').toLowerCase());
  return roles.some((role) => ['helper', 'provider', 'tutor'].includes(role));
}

function requireE164PhoneNumber(value) {
  const phoneNumber = String(value || '').replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(phoneNumber)) {
    throw new Error('Enter your WhatsApp number with its international country code, for example +27 71 234 5678.');
  }
  return phoneNumber;
}

function withSignupStage(error, stage) {
  const message = String(error?.message || 'The account setup step failed.');
  const wrapped = new Error(message);
  wrapped.code = error?.code || 'setup-failed';
  wrapped.setupStage = stage;
  wrapped.cause = error;
  return wrapped;
}

export async function saveCustomerContactNumber(phoneNumber) {
  const safePhone = requireE164PhoneNumber(phoneNumber);
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  try {
    const result = await httpsCallable(getFunctions(auth.app, 'us-central1'), 'setWhatsAppContactNumber')({
      role: 'customer',
      phoneNumber: safePhone,
    });
    return result.data || {};
  } catch (error) {
    throw withSignupStage(error, 'whatsapp_number_reservation');
  }
}

export async function ensureCustomerProfile(firebaseUser) {
  requireFirebase();
  const userRef = doc(db, 'users', firebaseUser.uid);
  try {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const bootstrap = httpsCallable(getFunctions(auth.app, 'us-central1'), 'ensureCustomerUserProfileV2');
    await bootstrap({});
  } catch (error) {
    if (String(error?.code || '').endsWith('/permission-denied')) {
      await signOut(auth).catch(() => null);
      throw new Error('This is a helper account. Please sign in through Uncedo Helpers.');
    }
    throw withSignupStage(error, 'customer_profile_bootstrap');
  }
  let saved;
  try {
    saved = await getDoc(userRef);
  } catch (error) {
    throw withSignupStage(error, 'customer_profile_verify');
  }
  if (!saved.exists()) {
    throw withSignupStage(new Error('The customer profile was not created. Please retry or contact Uncedo support.'), 'customer_profile_verify');
  }
  const profile = saved.data() || {};
  if (hasHelperRole(profile)) {
    await signOut(auth);
    throw new Error('This is a helper account. Please sign in through Uncedo Helpers.');
  }
  return { uid: firebaseUser.uid, ...saved.data() };
}

export async function signInWithEmail({ email, password }) {
  requireFirebase();
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  const profile = await ensureCustomerProfile(credential.user);
  const connection = await autoConnectBakayiseIdentity({ auth, user: credential.user, email, password });
  return { firebaseUser: credential.user, profile, connectionWarning: connection.warning };
}

export async function signUpWithEmail({ name, email, password, phoneNumber }) {
  requireFirebase();
  const safePhone = requireE164PhoneNumber(phoneNumber);
  const normalizedEmail = email.trim();
  let firebaseUser;
  try {
    const credential = await createUserWithEmailAndPassword(auth, normalizedEmail, password);
    firebaseUser = credential.user;
  } catch (error) {
    // Account creation and Firestore profile creation are separate operations.
    // If Auth succeeded but profile setup failed, retrying signup must resume the
    // signed-in account instead of leaving the user stuck at email-already-in-use.
    const currentUser = auth.currentUser;
    const sameAuthenticatedEmail = currentUser
      && String(currentUser.email || '').trim().toLowerCase() === normalizedEmail.toLowerCase();
    if (error?.code !== 'auth/email-already-in-use' || !sameAuthenticatedEmail) throw error;
    await reauthenticateWithCredential(currentUser, EmailAuthProvider.credential(normalizedEmail, password));
    firebaseUser = currentUser;
  }
  await updateProfile(firebaseUser, { displayName: name.trim() });
  await ensureCustomerProfile(firebaseUser);
  await saveCustomerContactNumber(safePhone);
  const profile = await ensureCustomerProfile(firebaseUser);
  const connection = await autoConnectBakayiseIdentity({ auth, user: firebaseUser, email: normalizedEmail, password });
  return { firebaseUser, profile, connectionWarning: connection.warning };
}

export async function signInWithGoogle({ phoneNumber = '' } = {}) {
  requireFirebase();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(auth, provider);
  await ensureCustomerProfile(credential.user);
  if (String(phoneNumber || '').trim()) await saveCustomerContactNumber(phoneNumber);
  const profile = await ensureCustomerProfile(credential.user);
  const connection = await autoConnectBakayiseIdentity({ auth, user: credential.user, googleCredential: GoogleAuthProvider.credentialFromResult(credential) });
  return { firebaseUser: credential.user, profile, connectionWarning: connection.warning };
}

export async function completeWhatsAppSignupLink({ token }) {
  requireFirebase();
  const safeToken = String(token || '').trim();
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(safeToken)) {
    throw new Error('This WhatsApp account link is invalid or expired. Return to the Uncedo chat and request a fresh link.');
  }
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  try {
    const callable = httpsCallable(getFunctions(auth.app, 'us-central1'), 'completeWhatsAppSignupLink');
    const result = await callable({ token: safeToken });
    return result.data || {};
  } catch (error) {
    throw withSignupStage(error, 'whatsapp_identity_link');
  }
}

export async function completeWhatsAppAccountLink({ token }) {
  requireFirebase();
  const safeToken = String(token || '').trim();
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(safeToken)) {
    throw new Error('This WhatsApp account link is invalid or expired. Return to the Uncedo chat and request a fresh link.');
  }
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const callable = httpsCallable(getFunctions(auth.app, 'us-central1'), 'completeWhatsAppAccountLink');
  const result = await callable({ token: safeToken });
  return result.data || {};
}

export async function updateCustomerProfile(uid, updates) {
  requireFirebase();
  const safeUpdates = { ...updates };
  if (Object.hasOwn(safeUpdates, 'phoneNumber')) {
    await saveCustomerContactNumber(safeUpdates.phoneNumber);
    delete safeUpdates.phoneNumber;
  }
  const userRef = doc(db, 'users', uid);
  if (Object.keys(safeUpdates).length) await setDoc(userRef, { ...safeUpdates, updatedAt: serverTimestamp() }, { merge: true });
  const saved = await getDoc(userRef);
  return { uid, ...saved.data() };
}

export async function signOutCustomer() {
  requireFirebase();
  await Promise.all([signOut(auth), signOutBakayiseIdentity()]);
}

export async function requestCustomerAccountDeletion({ reason = '' } = {}) {
  requireFirebase();
  if (!auth.currentUser) {
    throw new Error('Sign in to schedule account deletion.');
  }
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const callable = httpsCallable(getFunctions(auth.app, 'us-central1'), 'requestAccountDeletion');
  const result = await callable({
    role: 'customer',
    channel: 'web',
    reason: String(reason || '').trim(),
  });
  return result.data || {};
}

export async function reactivateCustomerAccount() {
  requireFirebase();
  if (!auth.currentUser) {
    throw new Error('Sign in to reactivate your account.');
  }
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const callable = httpsCallable(getFunctions(auth.app, 'us-central1'), 'reactivateDeletedAccount');
  const result = await callable({ channel: 'web' });
  return result.data || {};
}

export async function inspectWhatsAppAccountDeletionLink({ token }) {
  requireFirebase();
  const safeToken = String(token || '').trim();
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(safeToken)) {
    throw new Error('This WhatsApp account deletion link is invalid or expired.');
  }
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const callable = httpsCallable(getFunctions(auth.app, 'us-central1'), 'inspectWhatsAppAccountDeletionLink');
  const result = await callable({ token: safeToken });
  return result.data || {};
}

export async function confirmWhatsAppAccountDeletionLink({ token, action, confirmText = '', reason = '' }) {
  requireFirebase();
  const safeToken = String(token || '').trim();
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(safeToken)) {
    throw new Error('This WhatsApp account deletion link is invalid or expired.');
  }
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const callable = httpsCallable(getFunctions(auth.app, 'us-central1'), 'confirmWhatsAppAccountDeletionLink');
  const result = await callable({
    token: safeToken,
    action,
    confirmText: String(confirmText || '').trim(),
    reason: String(reason || '').trim(),
  });
  return result.data || {};
}
