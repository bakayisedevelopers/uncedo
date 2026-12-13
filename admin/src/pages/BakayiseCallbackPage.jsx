import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getFirebaseClients } from '../firebase/config';
import { isUserAdmin } from '../utils/admin';
import { completeBakayiseBrokerCallback } from '../services/bakayiseBrokerService';

export default function BakayiseCallbackPage() {
  const navigate = useNavigate();
  const [message, setMessage] = useState('Finishing Bakayise sign-in…');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const clients = await getFirebaseClients();
        const result = await completeBakayiseBrokerCallback({ auth: clients?.auth });
        const token = await result.user.getIdTokenResult(true);
        if (!isUserAdmin(result.user, token.claims || {})) {
          await clients.authModule.signOut(clients.auth).catch(() => null);
          throw new Error('This Uncedo account does not have the existing server-issued admin permission. Bakayise sign-in did not grant admin access.');
        }
        if (active) navigate(result.returnTo || '/dashboard', { replace: true });
      } catch (nextError) {
        if (active) setError(nextError?.message || 'Unable to finish Bakayise sign-in. Admin access was not changed.');
      }
    })();
    return () => { active = false; };
  }, [navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-dashboard-radial px-4 py-10">
      <section className="w-full max-w-lg rounded-[28px] border border-white/10 bg-ink-900/80 p-8 text-center text-white shadow-glow backdrop-blur">
        <img src="/admin-wordmark-light.png" alt="Uncedo Admin" className="mx-auto mb-5 h-11 w-auto object-contain" />
        <h1 className="text-2xl font-bold">Bakayise account</h1>
        <p className="mt-3 text-sm leading-6 text-ink-200">{error || message}</p>
        {error ? (
          <div className="mt-6 flex flex-col gap-3">
            <button type="button" onClick={() => navigate('/login')} className="text-sm font-semibold text-ink-200 underline">Return to sign-in</button>
          </div>
        ) : (
          <button type="button" onClick={() => navigate('/dashboard', { replace: true })} className="mt-6 rounded-2xl bg-brand px-4 py-3 text-sm font-bold text-white">Continue to admin console</button>
        )}
      </section>
    </div>
  );
}
