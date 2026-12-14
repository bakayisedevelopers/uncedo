import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, firebaseConfigured } from '../firebase/config';
import { autoConnectBakayiseIdentity } from '../services/bakayiseBrokerService';
import {
  ensureCustomerProfile,
  reactivateCustomerAccount,
  requestCustomerAccountDeletion,
  signInWithEmail,
  signInWithGoogle,
  signOutCustomer,
  signUpWithEmail,
  requireExistingCustomerProfile,
  updateCustomerProfile,
} from '../services/authService';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [initializing, setInitializing] = useState(Boolean(firebaseConfigured));
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    if (!firebaseConfigured || !auth) {
      setInitializing(false);
      return undefined;
    }
    return onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        setUser(null);
        setInitializing(false);
        return;
      }
      setUser(null);
      try {
        const profile = await requireExistingCustomerProfile(firebaseUser);
        if (auth.currentUser?.uid !== firebaseUser.uid) return;
        autoConnectBakayiseIdentity({ auth, user: firebaseUser });
        const token = await firebaseUser.getIdTokenResult();
        setUser({
          firebaseUser,
          profile,
          whatsappAuthenticated: token.claims.whatsappAuthenticated === true
            || Boolean(profile?.whatsappVerifiedAt && profile?.whatsappPhoneNumber),
        });
        setAuthError('');
      } catch (error) {
        if (auth.currentUser?.uid !== firebaseUser.uid) return;
        if (error?.code === 'uncedo/helper-account') await signOutCustomer().catch(() => null);
        setAuthError(error.message || 'Unable to load your account.');
      } finally {
        setInitializing(false);
      }
    });
  }, []);

  const refreshCustomerSession = useCallback(async ({ createProfile = false } = {}) => {
    const firebaseUser = auth?.currentUser;
    if (!firebaseUser) {
      setUser(null);
      return null;
    }
    const profile = createProfile
      ? await ensureCustomerProfile(firebaseUser)
      : await requireExistingCustomerProfile(firebaseUser);
    const token = await firebaseUser.getIdTokenResult();
    const session = {
      firebaseUser,
      profile,
      whatsappAuthenticated: token.claims.whatsappAuthenticated === true
        || Boolean(profile?.whatsappVerifiedAt && profile?.whatsappPhoneNumber),
    };
    setUser(session);
    setAuthError('');
    return session;
  }, []);

  const value = useMemo(() => ({
    authError,
    clearAuthError: () => setAuthError(''),
    initializing,
    user,
    signInWithEmail,
    signInWithGoogle,
    signUpWithEmail,
      refreshCustomerSession,
    signOut: signOutCustomer,
    requestAccountDeletion: async ({ reason = '' } = {}) => {
      const result = await requestCustomerAccountDeletion({ reason });
      if (user?.firebaseUser) {
        const refreshed = await ensureCustomerProfile(user.firebaseUser).catch(() => null);
        if (refreshed) {
          setUser((current) => current ? { ...current, profile: refreshed } : current);
        }
      }
      return result;
    },
    reactivateAccount: async () => {
      const result = await reactivateCustomerAccount();
      if (user?.firebaseUser) {
        const refreshed = await ensureCustomerProfile(user.firebaseUser).catch(() => null);
        if (refreshed) {
          setUser((current) => current ? { ...current, profile: refreshed } : current);
        }
      }
      return result;
    },
    updateProfile: async (updates) => {
      const profile = await updateCustomerProfile(user?.firebaseUser?.uid, updates);
      setUser((current) => current ? { ...current, profile } : current);
      return profile;
    },
  }), [authError, initializing, refreshCustomerSession, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be inside AuthProvider.');
  return context;
}
