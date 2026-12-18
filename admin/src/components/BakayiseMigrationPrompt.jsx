import { useEffect, useState } from 'react';
import { onIdTokenChanged, sendEmailVerification } from 'firebase/auth';
import { useLocation } from 'react-router-dom';
import { getFirebaseClients } from '../firebase/config';
import { useAuth } from '../hooks/useAuth';
import {
  setBakayiseAutoConnectSuppressed,
  startBakayiseBrokerSignIn,
} from '../services/bakayiseBrokerService';

const DISMISSED_PREFIX = 'uncedo-admin:bakayise-migration-dismissed:';
const VERIFICATION_RESEND_COOLDOWN_SECONDS = 90;

function verificationErrorMessage(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'auth/too-many-requests') {
    return 'Firebase is temporarily limiting verification emails. A previous email may already be on its way. Check your inbox and spam folder, then wait a few minutes before retrying.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Email verification is disabled for Uncedo Admin in Firebase Authentication. Enable the Email/Password provider and try again.';
  }
  if (code === 'auth/invalid-email') {
    return 'Firebase rejected the email address on this Uncedo Admin account. Update the account email, then try again.';
  }
  if (code === 'auth/user-token-expired') {
    return 'Your Uncedo Admin sign-in expired. Sign in again, then request a verification email.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Uncedo Admin could not reach Firebase. Check your connection, then try again.';
  }
  return code
    ? `Firebase could not send the verification email (${code}). Check your connection and try again.`
    : 'Firebase could not send the verification email. Check your connection and try again.';
}

export default function BakayiseMigrationPrompt() {
  const { user } = useAuth();
  const location = useLocation();
  const [productAuth, setProductAuth] = useState(null);
  const [visible, setVisible] = useState(false);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = window.setTimeout(() => {
      setResendCooldown((remaining) => Math.max(remaining - 1, 0));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  useEffect(() => {
    let active = true;
    let unsubscribe;
    setVisible(false);
    if (!user?.uid) return () => { active = false; };
    getFirebaseClients().then((clients) => {
      if (!active) return;
      const auth = clients?.auth;
      setProductAuth(auth || null);
      const firebaseUser = auth?.currentUser;
      if (!firebaseUser || firebaseUser.uid !== user.uid) return;
      try {
        if (window.sessionStorage.getItem(`${DISMISSED_PREFIX}${user.uid}`) === '1') return;
      } catch { /* Continue without dismissal persistence. */ }

      const evaluateIdentity = async (currentUser, forceRefresh = false) => {
        if (!active || currentUser?.uid !== user.uid) return;
        try {
          const token = await currentUser.getIdTokenResult(forceRefresh);
          if (!active) return;
          if (typeof token.claims?.bakayiseUid === 'string' && token.claims.bakayiseUid) {
            setVisible(false);
            try { window.sessionStorage.removeItem(`${DISMISSED_PREFIX}${user.uid}`); } catch { /* best effort */ }
            return;
          }
          const googleVerified = token.claims?.firebase?.sign_in_provider === 'google.com';
          setVerified(Boolean(currentUser.emailVerified || googleVerified));
          setVisible(true);
        } catch {
          if (active) setVisible(false);
        }
      };

      void evaluateIdentity(firebaseUser, true);
      unsubscribe = onIdTokenChanged(auth, (currentUser) => {
        if (!currentUser || currentUser.uid !== user.uid) {
          if (active) setVisible(false);
          return;
        }
        void evaluateIdentity(currentUser, false);
      });
    }).catch(() => {
      if (active) setVisible(false);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [user?.uid]);

  const currentFirebaseUser = () => {
    const currentUser = productAuth?.currentUser;
    return currentUser?.uid === user?.uid ? currentUser : null;
  };

  const startMigration = (action) => {
    const productUser = currentFirebaseUser();
    if (!productUser) {
      setError('Your Uncedo Admin session changed. Sign in again before connecting accounts.');
      return;
    }
    setBusy(true);
    setError('');
    setBakayiseAutoConnectSuppressed(true);
    try {
      const returnTo = `${location.pathname}${location.search}${location.hash}` || '/dashboard';
      startBakayiseBrokerSignIn({ action, migration: true, productUser, returnTo });
    } catch (cause) {
      setBakayiseAutoConnectSuppressed(false);
      setError(cause?.message || 'Could not open Bakayise account access.');
      setBusy(false);
    }
  };

  const sendVerification = async () => {
    setMessage('');
    setError('');
    const firebaseUser = currentFirebaseUser();
    if (!firebaseUser?.email) {
      setError('Add and verify an email address on your Uncedo Admin account before connecting it.');
      return;
    }
    if (resendCooldown > 0) return;
    setBusy(true);
    try {
      await firebaseUser.reload();
      const token = await firebaseUser.getIdTokenResult(true);
      const googleVerified = token.claims?.firebase?.sign_in_provider === 'google.com';
      if (firebaseUser.emailVerified || googleVerified) {
        setVerified(true);
        setMessage('This Uncedo Admin email is already verified. You can connect the account to Bakayise.');
        return;
      }
      await sendEmailVerification(firebaseUser);
      setResendCooldown(VERIFICATION_RESEND_COOLDOWN_SECONDS);
      setMessage(`We sent a verification email to ${firebaseUser.email}. Verify it, return here, then select “I’ve verified”.`);
    } catch (cause) {
      if (cause?.code === 'auth/too-many-requests') {
        setResendCooldown(VERIFICATION_RESEND_COOLDOWN_SECONDS);
      }
      setError(verificationErrorMessage(cause));
    } finally { setBusy(false); }
  };

  const confirmVerification = async () => {
    const firebaseUser = currentFirebaseUser();
    if (!firebaseUser) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await firebaseUser.reload();
      const token = await firebaseUser.getIdTokenResult(true);
      const googleVerified = token.claims?.firebase?.sign_in_provider === 'google.com';
      if (!firebaseUser.emailVerified && !googleVerified) {
        setMessage('Uncedo Admin has not received the email verification yet. Open the email link, then check again.');
        return;
      }
      setVerified(true);
      setMessage('Email verified. You can now connect this Uncedo Admin account to Bakayise.');
    } catch {
      setError('Uncedo Admin could not check the email verification status. Please try again.');
    } finally { setBusy(false); }
  };

  const dismiss = () => {
    if (user?.uid) {
      try { window.sessionStorage.setItem(`${DISMISSED_PREFIX}${user.uid}`, '1'); } catch { /* best effort */ }
    }
    setVisible(false);
    setError('');
  };

  if (!visible || !user) return null;
  return (
    <div className="fixed inset-0 z-[120] grid place-items-center overflow-y-auto bg-slate-950/75 p-4 backdrop-blur-sm">
      <section role="dialog" aria-modal="true" aria-labelledby="bakayise-admin-migration-title" className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-6 text-center text-white shadow-2xl sm:p-8">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-lime-300/20 bg-lime-300/10 text-2xl font-black text-lime-200" aria-hidden="true">B</span>
        <h2 id="bakayise-admin-migration-title" className="mt-5 text-xl font-bold">Connect your Uncedo Admin account</h2>
        <p className="mt-3 text-sm leading-6 text-slate-300">Use Bakayise Central for future sign-ins. Uncedo will connect it to this existing Admin profile and preserve its UID, roles, and access. Central sign-in does not grant Admin permission.</p>
        {user.email ? <p className="mt-3 break-all text-xs text-slate-400">Uncedo Admin account: {user.email}</p> : null}
        {!verified ? (
          <div className="mt-5 space-y-3">
            <p className="rounded-lg border border-amber-300/20 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">Verify this Uncedo Admin email before connecting it to Bakayise.</p>
            <button type="button" onClick={() => void sendVerification()} disabled={busy || resendCooldown > 0} className="w-full rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-slate-950 disabled:opacity-60">{busy ? 'Please wait…' : resendCooldown > 0 ? `Email sent — wait ${resendCooldown}s to resend` : 'Send verification email'}</button>
            <button type="button" onClick={() => void confirmVerification()} disabled={busy} className="w-full rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-slate-100 disabled:opacity-60">I’ve verified my email</button>
          </div>
        ) : (
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <button type="button" onClick={() => startMigration('signin')} disabled={busy} className="rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-slate-950 disabled:opacity-60">{busy ? 'Opening…' : 'I have a Bakayise account'}</button>
            <button type="button" onClick={() => startMigration('signup')} disabled={busy} className="rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-slate-100 disabled:opacity-60">Create a Bakayise account</button>
          </div>
        )}
        {message ? <p role="status" className="mt-4 text-sm text-slate-300">{message}</p> : null}
        {error ? <p role="alert" className="mt-4 rounded-lg bg-rose-950/70 px-3 py-2 text-sm text-rose-200">{error}</p> : null}
        <button type="button" onClick={dismiss} disabled={busy} className="mt-5 text-sm text-slate-400 underline underline-offset-4 disabled:opacity-60">Do this later</button>
      </section>
    </div>
  );
}
