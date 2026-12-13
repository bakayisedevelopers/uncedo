import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AuthMessage } from '../components/AuthMessage';
import MainLayout from '../layouts/MainLayout';
import { useAuth } from '../context/AuthContext';
import { auth, googleAuthEnabled } from '../firebase/config';
import {
  completeCustomerWhatsAppReauthentication,
  completeWhatsAppSignupLink,
  startCustomerWhatsAppReauthentication,
} from '../services/authService';
import { startBakayiseBrokerSignIn, startBakayiseProductLink } from '../services/bakayiseBrokerService';

export default function AuthPage({ mode = 'login' }) {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    authError,
    clearAuthError,
    initializing,
    user,
    signInWithEmail,
    signInWithGoogle,
    signUpWithEmail,
    reauthenticateCustomerForBakayiseLink,
  } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [signupLink, setSignupLink] = useState(null);
  const [signupLinkLoaded, setSignupLinkLoaded] = useState(false);
  const [linking, setLinking] = useState(false);
  const [whatsAppPhone, setWhatsAppPhone] = useState('');
  const [whatsAppCode, setWhatsAppCode] = useState('');
  const [whatsAppChallengeId, setWhatsAppChallengeId] = useState('');
  const linkIntent = new URLSearchParams(location.search).get('bakayiseAccountAction') === 'link';
  const linkPromiseRef = useRef(null);
  const autoLinkAttemptedTokenRef = useRef('');
  const isSignup = !linkIntent && (signupLink?.token
    ? signupLink.mode === 'signup'
    : mode === 'signup');

  useEffect(() => {
    const params = new URLSearchParams(String(window.location.hash || '').replace(/^#/, ''));
    const token = String(params.get('wa_signup_token') || '').trim();
    const role = String(params.get('wa_role') || '').trim().toLowerCase();
    const phone = String(params.get('wa_phone') || '').trim();
    const entryMode = String(params.get('wa_mode') || '').trim().toLowerCase();
    const fromNavigation = location.state?.whatsappSignupLink || null;
    const link = /^[A-Za-z0-9_-]{40,60}$/.test(token)
      ? { token, role: ['customer', 'helper'].includes(role) ? role : '', phone, mode: entryMode === 'signin' ? 'signin' : 'signup' }
      : fromNavigation;
    if (token) window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    setSignupLink(link);
    if (phone) setPhoneNumber(phone);
    setSignupLinkLoaded(true);
  }, [location.key, location.state]);

  async function finishWhatsAppLink() {
    if (!signupLink?.token) return null;
    if (linkPromiseRef.current) return linkPromiseRef.current;
    setLinking(true);
    const promise = completeWhatsAppSignupLink({ token: signupLink.token });
    linkPromiseRef.current = promise;
    try {
      const result = await promise;
      setSignupLink(null);
      setMessage('Your Uncedo account is linked to this WhatsApp number. Returning to your chat…');
      const returnUrl = String(result.returnUrl || '');
      if (/^https:\/\/wa\.me\/\d{8,15}$/.test(returnUrl)) window.location.assign(returnUrl);
      else navigate('/account', { replace: true });
      return result;
    } catch (nextError) {
      const stage = String(nextError?.setupStage || 'whatsapp_identity_link').replaceAll('_', ' ');
      setError(`Your Uncedo account is signed in, but WhatsApp linking stopped during ${stage}. ${nextError?.message || 'Please retry or contact Uncedo support.'}`);
      throw nextError;
    } finally {
      linkPromiseRef.current = null;
      setLinking(false);
    }
  }

  useEffect(() => {
    if (!signupLinkLoaded || !user || !signupLink?.token || linking) return;
    if (autoLinkAttemptedTokenRef.current === signupLink.token) return;
    autoLinkAttemptedTokenRef.current = signupLink.token;
    finishWhatsAppLink().catch(() => null);
  }, [signupLinkLoaded, user?.uid, signupLink?.token, linking]);

  const rawFrom = typeof location.state?.from === 'string' ? location.state.from.trim() : '';
  const returnDestination = (
    rawFrom.startsWith('/')
    && !rawFrom.startsWith('//')
    && !rawFrom.startsWith('/sign-in')
    && !rawFrom.startsWith('/sign-up')
  )
    ? rawFrom
    : '/account';

  useEffect(() => {
    if (!initializing && user && signupLinkLoaded && !signupLink?.token && !linkIntent) navigate(returnDestination, { replace: true });
  }, [initializing, linkIntent, navigate, returnDestination, signupLink?.token, signupLinkLoaded, user]);

  async function run(action) {
    setBusy(true);
    setError('');
    setMessage('');
    clearAuthError();
    try {
      await action();
      if (signupLink?.token) {
        await finishWhatsAppLink();
      } else {
        navigate(returnDestination, { replace: true });
      }
    } catch (nextError) {
      const code = String(nextError?.code || '');
      const message = code.includes('unauthorized-domain')
        ? 'This Uncedo website domain must be added to Firebase Authentication authorized domains.'
        : code.includes('failed-precondition')
          ? 'Bakayise account linking is not configured for Uncedo yet. Your existing account was not changed.'
          : nextError?.message || 'Unable to continue. Please try again.';
      const stage = nextError?.setupStage ? String(nextError.setupStage).replaceAll('_', ' ') : '';
      setError(stage ? `Account setup stopped during ${stage}. ${message}` : message);
    } finally {
      setBusy(false);
    }
  }

  async function runRedirect(action) {
    setBusy(true);
    setError('');
    setMessage('');
    clearAuthError();
    try {
      await action();
    } catch (nextError) {
      const code = String(nextError?.code || '');
      setError(code.includes('unauthorized-domain')
        ? 'This Uncedo website domain must be added to Firebase Authentication authorized domains.'
        : code.includes('failed-precondition')
          ? 'Bakayise account linking is not configured for Uncedo yet. Your existing account was not changed.'
          : nextError?.message || 'Unable to continue. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submitEmail(event) {
    event.preventDefault();
    if (linkIntent) {
      await runRedirect(async () => {
        const result = await reauthenticateCustomerForBakayiseLink({ email, password });
        await startBakayiseProductLink({ auth, user: result.firebaseUser });
      });
      return;
    }
    if (isSignup) {
      await run(() => signUpWithEmail({ name, email, password, phoneNumber }));
    } else {
      await run(() => signInWithEmail({ email, password }));
    }
  }

  async function sendWhatsAppLinkCode() {
    setBusy(true); setError(''); setMessage('');
    try {
      const challengeId = await startCustomerWhatsAppReauthentication(whatsAppPhone);
      if (!challengeId) throw new Error('Unable to start WhatsApp verification. Request a new code.');
      setWhatsAppChallengeId(challengeId);
      setMessage('If that number is linked to an existing customer account, a one-time code was sent to it. Enter the code to confirm the account.');
    } catch (nextError) {
      setError(nextError?.message || 'Unable to send the WhatsApp verification code.');
    } finally { setBusy(false); }
  }

  async function verifyWhatsAppAndLink() {
    setBusy(true); setError(''); setMessage('');
    try {
      const firebaseUser = await completeCustomerWhatsAppReauthentication({ challengeId: whatsAppChallengeId, code: whatsAppCode });
      await startBakayiseProductLink({ auth, user: firebaseUser });
    } catch (nextError) {
      setError(nextError?.message || 'Unable to verify the WhatsApp account.');
      setBusy(false);
    }
  }

  const title = isSignup ? 'Create your Uncedo account' : 'Welcome back';
  const linkWithGoogle = () => runRedirect(async () => {
    const result = await reauthenticateCustomerForBakayiseLink({ method: 'google' });
    await startBakayiseProductLink({ auth, user: result.firebaseUser });
  });
  const startBrokerSignIn = (action) => runRedirect(() => {
    const phone = String(signupLink?.phone || phoneNumber || '').replace(/[\s().-]/g, '');
    if (action === 'signup' && !/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw new Error('Enter your WhatsApp number with its international country code before creating your account.');
    }
    return startBakayiseBrokerSignIn({ action, returnTo: returnDestination, phoneNumber: phone });
  });

  return (
    <MainLayout>
      <main className="mx-auto grid min-h-[75vh] max-w-6xl items-center gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[0.9fr_1.1fr] lg:px-8">
        <section>
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-brand">Customer account</p>
          <h1 className="mt-3 text-4xl font-black tracking-tight text-zinc-900">{linkIntent ? 'Link your Bakayise account' : title}</h1>
          <p className="mt-4 max-w-xl text-zinc-600">
            {linkIntent
              ? 'Authenticate with the existing Uncedo account you want to keep. Bakayise will be linked to that same account and its existing data.'
              : 'Sign in with your Uncedo account. If you opened a WhatsApp setup link, authenticate with your email account to connect that chat to your profile.'}
          </p>
          <ul className="mt-7 space-y-3 text-sm text-zinc-700">
            <li>• Your account and profile are saved under your Firebase identity.</li>
            <li>• Complete your customer details after signing in.</li>
            <li>• Existing customer payment setup remains in the Uncedo app.</li>
          </ul>
        </section>

        <section className="app-surface p-6 sm:p-8">
          <AuthMessage text={error || authError} />
          <AuthMessage text={message} tone="info" />
          {signupLink?.token ? (
            <div className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
              <p className="font-bold">Connect your WhatsApp chat</p>
              <p className="mt-1">{signupLink.role === 'helper' ? 'Helper' : 'Customer'} account · WhatsApp number {signupLink.phone || 'will be verified by the secure link'}.</p>
              <p className="mt-1">{signupLink.mode === 'signin'
                ? 'Your email remains your sign-in method. Sign in to the matching account to connect this WhatsApp number.'
                : 'Create your account with your email to connect this WhatsApp number.'}</p>
            </div>
          ) : null}
          {error && signupLink?.token && user ? (
            <button type="button" disabled={linking} onClick={() => finishWhatsAppLink().catch(() => null)} className="mb-5 w-full rounded-xl border border-zinc-300 px-4 py-2 text-sm font-bold text-zinc-800 disabled:opacity-60">
              {linking ? 'Linking WhatsApp…' : 'Retry WhatsApp link'}
            </button>
          ) : null}

          {!signupLink?.token && isSignup && !linkIntent ? (
            <p className="mb-4 rounded-xl border border-teal-200 bg-teal-50 p-3 text-center text-sm text-teal-950">
              Already have an Uncedo account?{' '}
              <Link className="font-bold underline" to="/sign-in?bakayiseAccountAction=link">I already have an account</Link>
            </p>
          ) : null}

          {linkIntent && user ? <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Signed in as {user.firebaseUser.email || user.firebaseUser.uid}. Re-enter the account’s current password to confirm the link.</p> : null}
          <form onSubmit={submitEmail} className="space-y-4">
            {isSignup ? <Field label="Full name" value={name} onChange={setName} autoComplete="name" required /> : null}
            {isSignup && !signupLink?.phone ? <Field label="WhatsApp number" value={phoneNumber} onChange={setPhoneNumber} type="tel" autoComplete="tel" placeholder="+27 71 234 5678" required /> : null}
            {signupLink?.phone ? <Field label="WhatsApp number to link" value={signupLink.phone} onChange={() => {}} type="tel" autoComplete="tel" disabled /> : null}
            <Field label="Email address" value={email} onChange={setEmail} type="email" autoComplete="email" required />
            <Field label="Password" value={password} onChange={setPassword} type="password" autoComplete={isSignup ? 'new-password' : 'current-password'} required minLength={6} />
            <button disabled={busy} className="w-full rounded-2xl bg-brand px-5 py-3 font-bold text-white transition hover:bg-brand-dark disabled:opacity-60">
              {busy ? 'Please wait…' : linkIntent ? 'Authenticate and link Bakayise' : isSignup ? 'Create account' : 'Sign in'}
            </button>
          </form>

          {linkIntent ? (
            <div className="mt-5 rounded-2xl border border-teal-200 bg-teal-50 p-4">
              <p className="font-bold text-sm text-teal-950">Verify with WhatsApp</p>
              <p className="mt-1 text-xs leading-5 text-teal-900">If WhatsApp is the current sign-in method for this customer account, request a one-time code. The server verifies the code and account role before linking Bakayise.</p>
              <div className="mt-3 space-y-3">
                <Field label="WhatsApp number" value={whatsAppPhone} onChange={setWhatsAppPhone} type="tel" autoComplete="tel" placeholder="+27 71 234 5678" />
                {!whatsAppChallengeId ? (
                  <button type="button" disabled={busy || !whatsAppPhone.trim()} onClick={sendWhatsAppLinkCode} className="w-full rounded-xl border border-teal-700/20 bg-white px-4 py-2.5 text-sm font-bold text-teal-950 disabled:opacity-60">{busy ? 'Sending code…' : 'Send one-time code'}</button>
                ) : (
                  <>
                    <Field label="6-digit code" value={whatsAppCode} onChange={setWhatsAppCode} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} />
                    <button type="button" disabled={busy || whatsAppCode.length !== 6} onClick={verifyWhatsAppAndLink} className="w-full rounded-xl bg-teal-800 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60">{busy ? 'Verifying and linking…' : 'Verify and link Bakayise'}</button>
                  </>
                )}
              </div>
            </div>
          ) : null}

          {signupLink?.token && signupLink.mode !== 'signin' ? (
            <p className="mt-4 text-center text-sm text-zinc-600">
              Already created an Uncedo account?{' '}
              <Link
                className="font-bold text-brand underline"
                to="/sign-in"
                state={{ whatsappSignupLink: { ...signupLink, mode: 'signin' } }}
              >
                Sign in to finish linking WhatsApp
              </Link>
            </p>
          ) : null}

          <div className="my-6 flex items-center gap-3 text-xs font-semibold uppercase tracking-wider text-zinc-400"><span className="h-px flex-1 bg-zinc-200" />or<span className="h-px flex-1 bg-zinc-200" /></div>
          {!linkIntent ? <>
          <button type="button" disabled={busy} onClick={() => startBrokerSignIn(isSignup ? 'signup' : 'signin')} className="flex w-full items-center justify-center gap-3 rounded-2xl bg-zinc-900 px-5 py-3 font-bold text-white transition hover:bg-zinc-800 disabled:opacity-60">
            {isSignup ? 'Create Uncedo account with Bakayise' : 'Sign in with Bakayise'}
          </button>
          <p className="mt-2 text-center text-xs text-zinc-500">Your Bakayise identity is linked only after the Uncedo account is verified.</p>
          </> : <p className="mt-2 text-center text-xs text-zinc-500">Authenticate with the existing Uncedo sign-in method before linking Bakayise.</p>}
          {linkIntent && googleAuthEnabled ? (
            <button type="button" disabled={busy} onClick={linkWithGoogle} className="mt-3 flex w-full items-center justify-center gap-3 rounded-2xl border border-zinc-200 bg-white px-5 py-3 font-bold text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60">
              <GoogleMark /> Sign in with Google and link
            </button>
          ) : null}
          {!linkIntent ? <>
          <div className="my-6 flex items-center gap-3 text-xs font-semibold uppercase tracking-wider text-zinc-400"><span className="h-px flex-1 bg-zinc-200" />or<span className="h-px flex-1 bg-zinc-200" /></div>
          <button type="button" disabled={busy || !googleAuthEnabled || (isSignup && !phoneNumber.trim())} onClick={() => run(() => signInWithGoogle(isSignup ? { phoneNumber } : {}))} className="flex w-full items-center justify-center gap-3 rounded-2xl border border-zinc-200 bg-white px-5 py-3 font-bold text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60">
            <GoogleMark /> Continue with Google
          </button>
          {!googleAuthEnabled ? <p className="text-center text-xs text-zinc-500">Google sign-in is awaiting Firebase OAuth provider setup.</p> : null}
          </> : null}
          <p className="mt-4 text-center text-xs leading-5 text-zinc-500">
            By continuing, you agree to Uncedo’s{' '}
            <Link className="font-semibold underline" to="/terms">Terms of Service</Link>,{' '}
            <Link className="font-semibold underline" to="/payment-pricing-policy">Payment Policy</Link>,{' '}
            <Link className="font-semibold underline" to="/refund-policy">Refund Policy</Link>, and acknowledge personal-information processing under POPIA in our{' '}
            <Link className="font-semibold underline" to="/privacy-policy">Privacy Policy &amp; POPIA Notice</Link>.
          </p>
          {!signupLink?.token && !linkIntent ? (
            <p className="mt-6 text-center text-sm text-zinc-600">
              {isSignup ? 'Already registered?' : 'New to Uncedo?'}{' '}
              <Link className="font-bold text-brand underline" to={isSignup ? '/sign-in' : '/sign-up'}>
                {isSignup ? 'Sign in' : 'Create an account'}
              </Link>
            </p>
          ) : null}
        </section>
      </main>
    </MainLayout>
  );
}

function Field({ label, value, onChange, ...props }) {
  return (
    <label className="block space-y-1.5 text-sm font-semibold text-zinc-700">
      <span>{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} className="w-full rounded-xl border border-zinc-300 bg-white px-4 py-3 text-zinc-900 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/15 disabled:bg-zinc-100" {...props} />
    </label>
  );
}

function GoogleMark() {
  return <span aria-hidden="true" className="text-xl font-black text-[#4285f4]">G</span>;
}
