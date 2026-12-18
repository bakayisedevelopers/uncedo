import { useEffect, useState } from 'react';
import { onIdTokenChanged, sendEmailVerification } from 'firebase/auth';
import { useLocation } from 'react-router-dom';
import { auth } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import {
  readPendingBakayiseProductLink,
  setBakayiseAutoConnectSuppressed,
  startBakayiseBrokerSignIn,
} from '../services/bakayiseBrokerService';

const DISMISSED_PREFIX = 'uncedo:bakayise-migration-dismissed:';
const SKIPPED_PATHS = new Set(['/auth/bakayise/callback', '/sign-in', '/sign-up', '/whatsapp-link', '/delete-account']);

export default function BakayiseMigrationPrompt() {
  const { user, initializing } = useAuth();
  const location = useLocation();
  const firebaseUser = user?.firebaseUser || null;
  const [visible, setVisible] = useState(false);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setVisible(false);
    setMessage('');
    setError('');
    if (initializing || !firebaseUser?.uid || SKIPPED_PATHS.has(location.pathname)
      || readPendingBakayiseProductLink()) return () => { active = false; };

    const uid = firebaseUser.uid;
    try {
      if (window.sessionStorage.getItem(`${DISMISSED_PREFIX}${uid}`) === '1') {
        return () => { active = false; };
      }
    } catch { /* Continue without dismissal persistence. */ }

    const evaluateIdentity = async (currentUser, forceRefresh = false) => {
      if (!active || currentUser?.uid !== uid) return;
      try {
        const token = await currentUser.getIdTokenResult(forceRefresh);
        if (!active) return;
        if (typeof token.claims?.bakayiseUid === 'string' && token.claims.bakayiseUid) {
          setVisible(false);
          try { window.sessionStorage.removeItem(`${DISMISSED_PREFIX}${uid}`); } catch { /* best effort */ }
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
    const unsubscribe = auth
      ? onIdTokenChanged(auth, (currentUser) => {
        if (!currentUser || currentUser.uid !== uid) {
          if (active) setVisible(false);
          return;
        }
        void evaluateIdentity(currentUser, false);
      })
      : undefined;
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [firebaseUser?.uid, initializing, location.pathname]);

  const startMigration = (action) => {
    if (!firebaseUser) return;
    setBusy(true);
    setError('');
    setBakayiseAutoConnectSuppressed(true);
    try {
      const returnTo = `${location.pathname}${location.search}${location.hash}` || '/account';
      startBakayiseBrokerSignIn({ action, migration: true, productUser: firebaseUser, returnTo });
    } catch (cause) {
      setBakayiseAutoConnectSuppressed(false);
      setError(cause?.message || 'Could not open Bakayise account access.');
      setBusy(false);
    }
  };

  const sendVerification = async () => {
    if (!firebaseUser?.email) {
      setError('Add and verify an email address on your Uncedo account before connecting it.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await sendEmailVerification(firebaseUser);
      setMessage(`We sent a verification email to ${firebaseUser.email}. Verify it, return here, then select “I’ve verified”.`);
    } catch {
      setError('Uncedo could not send a verification email. Try again or contact support.');
    } finally {
      setBusy(false);
    }
  };

  const confirmVerification = async () => {
    if (!firebaseUser) return;
    setBusy(true);
    setError('');
    try {
      await firebaseUser.reload();
      const token = await firebaseUser.getIdTokenResult(true);
      const googleVerified = token.claims?.firebase?.sign_in_provider === 'google.com';
      if (!firebaseUser.emailVerified && !googleVerified) {
        setMessage('Uncedo has not received the email verification yet. Open the email link, then check again.');
        return;
      }
      setVerified(true);
      setMessage('Email verified. You can now connect this Uncedo account to Bakayise.');
    } catch {
      setError('Uncedo could not check the email verification status. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    if (firebaseUser?.uid) {
      try { window.sessionStorage.setItem(`${DISMISSED_PREFIX}${firebaseUser.uid}`, '1'); } catch { /* best effort */ }
    }
    setVisible(false);
    setError('');
  };

  if (!visible || !firebaseUser) return null;
  return (
    <div className="fixed inset-0 z-[120] grid place-items-center overflow-y-auto bg-slate-950/70 p-4 backdrop-blur-sm">
      <section role="dialog" aria-modal="true" aria-labelledby="bakayise-migration-title" className="w-full max-w-lg rounded-3xl border border-zinc-700 bg-zinc-950 p-6 text-center text-white shadow-2xl sm:p-8">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-lime-300/30 bg-lime-300/10 text-2xl font-black text-lime-300" aria-hidden="true">B</div>
        <h2 id="bakayise-migration-title" className="mt-5 text-xl font-bold">Connect your Uncedo account</h2>
        <p className="mt-3 text-sm leading-6 text-zinc-300">Use your Bakayise Central account for future sign-ins. Uncedo will connect it to this existing profile and preserve your UID, customer data, and account history.</p>
        {firebaseUser.email ? <p className="mt-3 break-all text-xs text-zinc-400">Uncedo account: {firebaseUser.email}</p> : null}
        {!verified ? (
          <div className="mt-5 space-y-3">
            <p className="rounded-xl border border-amber-300/20 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">Verify this Uncedo email before connecting it to Bakayise.</p>
            <button type="button" onClick={() => void sendVerification()} disabled={busy} className="w-full rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-zinc-950 disabled:opacity-60">{busy ? 'Please wait…' : 'Send verification email'}</button>
            <button type="button" onClick={() => void confirmVerification()} disabled={busy} className="w-full rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">I’ve verified my email</button>
          </div>
        ) : (
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <button type="button" onClick={() => startMigration('signin')} disabled={busy} className="rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-zinc-950 disabled:opacity-60">{busy ? 'Opening…' : 'I have a Bakayise account'}</button>
            <button type="button" onClick={() => startMigration('signup')} disabled={busy} className="rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">Create a Bakayise account</button>
          </div>
        )}
        {message ? <p role="status" className="mt-4 text-sm text-zinc-300">{message}</p> : null}
        {error ? <p role="alert" className="mt-4 rounded-xl bg-rose-950 px-3 py-2 text-sm text-rose-200">{error}</p> : null}
        <button type="button" onClick={dismiss} disabled={busy} className="mt-5 text-sm text-zinc-400 underline underline-offset-4 disabled:opacity-60">Do this later</button>
      </section>
    </div>
  );
}
