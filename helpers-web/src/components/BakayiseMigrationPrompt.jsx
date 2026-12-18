import { useEffect, useState } from 'react';
import { onIdTokenChanged, sendEmailVerification } from 'firebase/auth';
import { getFirebaseClients } from '../firebase/config';
import {
  setBakayiseAutoConnectSuppressed,
  startBakayiseBrokerSignIn,
} from '../services/bakayiseBrokerService';

const DISMISSED_PREFIX = 'uncedo-helpers:bakayise-migration-dismissed:';
const SKIPPED_PATHS = new Set(['/auth/bakayise/callback', '/sign-in', '/sign-up', '/whatsapp-link', '/delete-account']);

export function BakayiseMigrationPrompt({ user, pathname = '/' }) {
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
    if (!user?.uid || SKIPPED_PATHS.has(pathname)) return () => { active = false; };

    let auth;
    try { auth = getFirebaseClients().auth; } catch { return () => { active = false; }; }
    const firebaseUser = auth?.currentUser;
    if (!firebaseUser || firebaseUser.uid !== user.uid) return () => { active = false; };
    const uid = firebaseUser.uid;
    try {
      if (window.sessionStorage.getItem(`${DISMISSED_PREFIX}${uid}`) === '1') return () => { active = false; };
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
    const unsubscribe = onIdTokenChanged(auth, (currentUser) => {
      if (!currentUser || currentUser.uid !== uid) {
        if (active) setVisible(false);
        return;
      }
      void evaluateIdentity(currentUser, false);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [user?.uid, pathname]);

  const currentFirebaseUser = () => {
    try {
      const currentUser = getFirebaseClients().auth?.currentUser;
      return currentUser?.uid === user?.uid ? currentUser : null;
    } catch { return null; }
  };

  const startMigration = (action) => {
    const productUser = currentFirebaseUser();
    if (!productUser) {
      setError('Your Uncedo Helpers session changed. Sign in again before connecting accounts.');
      return;
    }
    setBusy(true);
    setError('');
    setBakayiseAutoConnectSuppressed(true);
    try {
      const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}` || '/home';
      startBakayiseBrokerSignIn({ action, migration: true, productUser, returnTo });
    } catch (cause) {
      setBakayiseAutoConnectSuppressed(false);
      setError(cause?.message || 'Could not open Bakayise account access.');
      setBusy(false);
    }
  };

  const sendVerification = async () => {
    const firebaseUser = currentFirebaseUser();
    if (!firebaseUser?.email) {
      setError('Add and verify an email address on your Uncedo Helpers account before connecting it.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await sendEmailVerification(firebaseUser);
      setMessage(`We sent a verification email to ${firebaseUser.email}. Verify it, return here, then select “I’ve verified”.`);
    } catch {
      setError('Uncedo Helpers could not send a verification email. Try again or contact support.');
    } finally { setBusy(false); }
  };

  const confirmVerification = async () => {
    const firebaseUser = currentFirebaseUser();
    if (!firebaseUser) return;
    setBusy(true);
    setError('');
    try {
      await firebaseUser.reload();
      const token = await firebaseUser.getIdTokenResult(true);
      const googleVerified = token.claims?.firebase?.sign_in_provider === 'google.com';
      if (!firebaseUser.emailVerified && !googleVerified) {
        setMessage('Uncedo Helpers has not received the email verification yet. Open the email link, then check again.');
        return;
      }
      setVerified(true);
      setMessage('Email verified. You can now connect this Uncedo Helpers account to Bakayise.');
    } catch {
      setError('Uncedo Helpers could not check the email verification status. Please try again.');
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
      <section role="dialog" aria-modal="true" aria-labelledby="bakayise-helpers-migration-title" className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-6 text-center text-white shadow-2xl sm:p-8">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-lime-300/20 bg-lime-300/10 text-2xl font-black text-lime-200" aria-hidden="true">B</span>
        <h2 id="bakayise-helpers-migration-title" className="mt-5 text-xl font-bold">Connect your Uncedo Helpers account</h2>
        <p className="mt-3 text-sm leading-6 text-slate-300">Use Bakayise Central for future sign-ins. Uncedo will connect it to this existing helper profile and preserve your UID, workspace access, roles, and approval status.</p>
        {user.email ? <p className="mt-3 break-all text-xs text-slate-400">Uncedo Helpers account: {user.email}</p> : null}
        {!verified ? (
          <div className="mt-5 space-y-3">
            <p className="rounded-lg border border-amber-300/20 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">Verify this Uncedo Helpers email before connecting it to Bakayise.</p>
            <button type="button" onClick={() => void sendVerification()} disabled={busy} className="w-full rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-slate-950 disabled:opacity-60">{busy ? 'Please wait…' : 'Send verification email'}</button>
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
