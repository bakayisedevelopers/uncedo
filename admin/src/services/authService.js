import { getFirebaseClients } from '../firebase/config';
import { reauthenticateWithCredential } from 'firebase/auth';
import { EmailAuthProvider } from 'firebase/auth';
import { isUserAdmin } from '../utils/admin';

const REMEMBER_ME_KEY = 'uncedo_admin_remember_me';

async function requireAdminClaim(user) {
  const token = await user.getIdTokenResult(true);
  if (!isUserAdmin(user, token?.claims || {})) throw new Error('This Firebase account does not have the existing server-issued Uncedo admin permission. Bakayise was not linked.');
  return token.claims || {};
}

export async function reauthenticateAdminForBakayiseLink({ email, password, rememberMe = true } = {}) {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const { auth, authModule } = clients;
  let user = auth.currentUser;
  if (!user) {
    const { browserLocalPersistence, browserSessionPersistence, setPersistence, signInWithEmailAndPassword } = authModule;
    await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence);
    user = (await signInWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''))).user;
  } else {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || normalizedEmail !== String(user.email || '').trim().toLowerCase()) throw new Error('Enter the email address for the currently signed-in admin account.');
    if (!user.providerData.some((provider) => provider.providerId === 'password')) throw new Error('This admin account does not use email and password. Authenticate with its current method or contact an administrator.');
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(normalizedEmail, String(password || '')));
  }
  await requireAdminClaim(user);
  return user;
}

export function getRememberMePreference() {
  try {
    return window.localStorage.getItem(REMEMBER_ME_KEY) !== 'false';
  } catch (_error) {
    return true;
  }
}

export function setRememberMePreference(nextValue) {
  try {
    window.localStorage.setItem(REMEMBER_ME_KEY, nextValue ? 'true' : 'false');
  } catch (_error) {
    // Ignore storage failures.
  }
}

export async function loginWithEmail({ email, password, rememberMe = true }) {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { auth, authModule } = clients;
  const { browserLocalPersistence, browserSessionPersistence, setPersistence, signInWithEmailAndPassword } = authModule;
  await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence);
  const credential = await signInWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
  return credential.user;
}

export async function logoutUser() {
  const clients = await getFirebaseClients();
  if (!clients) return;
  await clients.authModule.signOut(clients.auth);
}

export function subscribeToAuthChanges(callback) {
  let unsub = () => {};

  getFirebaseClients()
    .then((clients) => {
      if (!clients) {
        callback(null);
        return;
      }

      const authChanged = clients.authModule?.onAuthStateChanged;
      if (typeof authChanged !== 'function') {
        callback(clients.auth?.currentUser || null);
        return;
      }

      try {
        unsub = authChanged(clients.auth, (user) => {
          callback(user || null);
        });
      } catch (_error) {
        callback(clients.auth?.currentUser || null);
      }
    })
    .catch(() => {
      callback(null);
    });

  return () => unsub?.();
}
