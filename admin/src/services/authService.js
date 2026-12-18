import { getFirebaseClients } from '../firebase/config';
import {
  autoConnectBakayiseIdentity,
  clearPendingBakayiseProductLink,
  signOutBakayiseIdentity,
} from './bakayiseBrokerService';
import { isUserAdmin } from '../utils/admin';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';

const REMEMBER_ME_KEY = 'uncedo_admin_remember_me';

async function requireAdminClaim(user) {
  const token = await user.getIdTokenResult(true);
  if (!isUserAdmin(user, token?.claims || {})) throw new Error('This Firebase account does not have the existing server-issued Uncedo admin permission.');
  return token.claims || {};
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
  try {
    await requireAdminClaim(credential.user);
  } catch (error) {
    await authModule.signOut(auth).catch(() => null);
    throw error;
  }
  autoConnectBakayiseIdentity({ auth, user: credential.user });
  return credential.user;
}

export async function loginWithGoogle({ rememberMe = true } = {}) {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const { auth, authModule } = clients;
  const { browserLocalPersistence, browserSessionPersistence, setPersistence } = authModule;
  await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(auth, provider);
  try {
    await requireAdminClaim(credential.user);
  } catch (error) {
    await authModule.signOut(auth).catch(() => null);
    throw error;
  }
  autoConnectBakayiseIdentity({ auth, user: credential.user });
  return credential.user;
}

export async function logoutUser() {
  clearPendingBakayiseProductLink();
  const clients = await getFirebaseClients();
  if (!clients) return;
  await Promise.all([clients.authModule.signOut(clients.auth), signOutBakayiseIdentity()]);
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
          if (user) {
            void requireAdminClaim(user)
              .then(() => autoConnectBakayiseIdentity({ auth: clients.auth, user }))
              .catch(() => {});
          }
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
