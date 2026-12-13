import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { auth } from '../firebase/config';
import { requireExistingCustomerProfile, ensureCustomerProfile, saveCustomerContactNumber, signOutCustomer } from '../services/authService';
import { completeBakayiseBrokerCallback } from '../services/bakayiseBrokerService';

export default function BakayiseCallbackPage() {
  const navigate = useNavigate();
  const { refreshCustomerSession } = useAuth();
  const [message, setMessage] = useState('Finishing Bakayise sign-in…');
  const [error, setError] = useState('');
  const [returnTo, setReturnTo] = useState('/account');
  const [pendingCustomerUser, setPendingCustomerUser] = useState(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [savingCustomerSetup, setSavingCustomerSetup] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      let callbackResult = null;
      try {
        const result = await completeBakayiseBrokerCallback({ auth });
        callbackResult = result;
        if (result.returnTo) setReturnTo(result.returnTo);
        if (result.kind === 'link-return') {
          if (auth?.currentUser?.uid !== result.uid) {
            throw new Error('The original Uncedo account is no longer signed in. No account was merged. Sign in to the account you intended to keep and retry linking.');
          }
          if (active) {
            setMessage('You returned from Bakayise. Your original Uncedo account is still signed in.');
            setReturnTo(result.returnTo || '/account');
          }
          return;
        }
        if (result.action === 'signup') {
          if (auth?.currentUser?.uid === result.user.uid) {
            setPendingCustomerUser(result.user);
            setPhoneNumber(result.phoneNumber || '');
          }
          await ensureCustomerProfile(result.user);
          if (!result.phoneNumber) throw new Error('Add your WhatsApp number to finish creating the Uncedo customer account. Return to sign-up and enter it with the international country code.');
          await saveCustomerContactNumber(result.phoneNumber);
          await refreshCustomerSession({ createProfile: true });
          setPendingCustomerUser(null);
        } else {
          try {
            await requireExistingCustomerProfile(result.user);
          } catch (profileError) {
            await signOutCustomer().catch(() => null);
            throw new Error('No existing Uncedo customer account is linked to this Bakayise identity. If you already have an Uncedo account, use “I already have an account” to link it before creating another account.');
          }
        }
        if (!active) return;
        navigate(result.returnTo || (result.action === 'signup' ? '/account' : '/account'), { replace: true });
      } catch (nextError) {
        if (active) {
          if (callbackResult?.action === 'signup' && auth?.currentUser?.uid === callbackResult.user.uid) {
            setPendingCustomerUser(callbackResult.user);
            setPhoneNumber((current) => current || callbackResult.phoneNumber || '');
          }
          setError(nextError?.message || 'Unable to finish Bakayise sign-in. Your Uncedo account was not changed.');
        }
      }
    })();
    return () => { active = false; };
  }, [navigate, refreshCustomerSession]);

  async function retryCustomerSetup() {
    if (!pendingCustomerUser || auth?.currentUser?.uid !== pendingCustomerUser.uid) {
      setError('The Uncedo session changed. Start again and link the existing account you want to keep.');
      setPendingCustomerUser(null);
      return;
    }
    setSavingCustomerSetup(true);
    setError('');
    try {
      await ensureCustomerProfile(pendingCustomerUser);
      await saveCustomerContactNumber(phoneNumber);
      await refreshCustomerSession({ createProfile: true });
      setPendingCustomerUser(null);
      navigate(returnTo || '/account', { replace: true });
    } catch (nextError) {
      setError(nextError?.message || 'Unable to finish your customer account setup. Check the WhatsApp number and try again.');
    } finally {
      setSavingCustomerSetup(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-[75vh] max-w-xl flex-col justify-center px-4 py-12">
      <section className="app-surface p-8 text-center">
        <h1 className="text-2xl font-black text-zinc-900">Bakayise account</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-600">{error || message}</p>
        {pendingCustomerUser ? (
          <div className="mt-6 space-y-3 text-left">
            <label className="block space-y-1.5 text-sm font-semibold text-zinc-700">
              <span>WhatsApp number with country code</span>
              <input value={phoneNumber} onChange={(event) => setPhoneNumber(event.target.value)} type="tel" autoComplete="tel" placeholder="+27 71 234 5678" className="w-full rounded-xl border border-zinc-300 bg-white px-4 py-3 text-zinc-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/15" />
            </label>
            <button type="button" disabled={savingCustomerSetup || !phoneNumber.trim()} onClick={retryCustomerSetup} className="w-full rounded-xl bg-brand px-5 py-3 font-bold text-white disabled:opacity-60">
              {savingCustomerSetup ? 'Saving account details…' : 'Finish customer account setup'}
            </button>
          </div>
        ) : error ? (
          <div className="mt-6 flex flex-col gap-3">
            <Link className="rounded-xl bg-brand px-5 py-3 font-bold text-white" to="/sign-in?bakayiseAccountAction=link">I already have an Uncedo account</Link>
            <Link className="text-sm font-semibold text-brand underline" to="/sign-up">Create a new Uncedo account</Link>
          </div>
        ) : returnTo ? (
          <button type="button" onClick={() => navigate(returnTo, { replace: true })} className="mt-6 rounded-xl bg-brand px-5 py-3 font-bold text-white">Continue to Uncedo</button>
        ) : null}
      </section>
    </main>
  );
}
