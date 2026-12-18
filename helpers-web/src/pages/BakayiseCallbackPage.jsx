import { useEffect, useState } from 'react';
import { completeBakayiseBrokerCallback } from '../services/bakayiseBrokerService';
import {
  shouldBlockAsCustomer,
  shouldTreatAsHelper,
  signOutHelperAccount,
  upsertHelperProfile,
} from '../services/helperDataService';
import { getFirebaseClients } from '../firebase/config';

export function BakayiseCallbackPage({ onNavigate, onAuthenticated }) {
  const [message, setMessage] = useState('Finishing account access…');
  const [error, setError] = useState('');
  const [returnTo, setReturnTo] = useState('/home');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { auth, db, firestoreModule } = await getFirebaseClients();
        const result = await completeBakayiseBrokerCallback({ auth });
        if (result.kind === 'link-required') {
          if (active) onNavigate('/sign-in');
          return;
        }
        const snap = await firestoreModule.getDoc(firestoreModule.doc(db, 'users', result.user.uid));
        const existing = snap.exists() ? snap.data() || {} : null;
        let profile = existing;
        if (result.action === 'signup') {
          if (existing && !shouldTreatAsHelper(existing)) {
            await signOutHelperAccount().catch(() => null);
            throw new Error('This Uncedo identity is already linked to a different local account. No helper role was added. Sign in to the existing helper account or contact support.');
          }
          profile = await upsertHelperProfile({
            uid: result.user.uid,
            email: result.identityDefaults.email || result.user.email || '',
            fullName: result.identityDefaults.displayName || result.user.displayName || '',
          });
        } else if (!profile || !shouldTreatAsHelper(profile) || shouldBlockAsCustomer(profile)) {
          await signOutHelperAccount().catch(() => null);
          throw new Error('No helper profile is linked to this shared account yet. Use the existing Uncedo Helpers account once to connect it, then continue with the shared account.');
        }
        if (!active) return;
        onAuthenticated?.({
          uid: result.user.uid,
          email: result.user.email || result.identityDefaults.email || '',
          displayName: profile?.fullName || result.identityDefaults.displayName || result.user.displayName || '',
          profile: { uid: result.user.uid, ...profile },
        });
        const next = result.returnTo || (result.action === 'signup' ? '/onboarding' : '/home');
        onNavigate(next);
      } catch (nextError) {
        if (active) setError(nextError?.message || 'Unable to finish account access. Your Uncedo account was not changed.');
      }
    })();
    return () => { active = false; };
  }, [onAuthenticated, onNavigate]);

  return (
    <main className="min-h-screen bg-canvas flex items-center justify-center px-4 py-10">
      <section className="w-full max-w-lg rounded-3xl border border-border bg-surface px-6 py-8 text-center shadow-sm">
        <img src="/helpers-wordmark.png" alt="Uncedo Helpers" className="mx-auto mb-5 h-10 w-auto object-contain" />
        <h1 className="text-2xl font-bold text-ink-900">Shared account</h1>
        <p className="mt-3 text-sm leading-6 text-ink-600">{error || message}</p>
        {error ? (
          <div className="mt-6 flex flex-col gap-3">
            <button type="button" onClick={() => onNavigate('/sign-in')} className="rounded-xl bg-tealbrand-700 px-4 py-3 font-semibold text-white">Sign in to an existing helper account</button>
            <button type="button" onClick={() => onNavigate('/sign-up')} className="text-sm font-semibold text-tealbrand-700 underline">Create a new helper account</button>
          </div>
        ) : (
          <button type="button" onClick={() => onNavigate(returnTo)} className="mt-6 rounded-xl bg-tealbrand-700 px-4 py-3 font-semibold text-white">Continue to Uncedo Helpers</button>
        )}
      </section>
    </main>
  );
}
