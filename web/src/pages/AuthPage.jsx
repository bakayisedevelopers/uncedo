import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AuthMessage } from '../components/AuthMessage';
import MainLayout from '../layouts/MainLayout';
import { useAuth } from '../context/AuthContext';
import { auth, googleAuthEnabled } from '../firebase/config';
import {
  completeWhatsAppSignupLink,
  requireExistingCustomerProfile,
} from '../services/authService';
import {
  clearPendingBakayiseProductLink,
  connectExistingProductAccountToBakayise,
  readPendingBakayiseProductLink,
  setBakayiseAutoConnectSuppressed,
  startBakayiseBrokerSignIn,
} from '../services/bakayiseBrokerService';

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
    refreshCustomerSession,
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
  const [pendingBakayiseLink, setPendingBakayiseLink] = useState(() => readPendingBakayiseProductLink());
  const linkPromiseRef = useRef(null);
  const autoLinkAttemptedTokenRef = useRef('');
  const centralLinkRequired = Boolean(pendingBakayiseLink || location.state?.bakayiseLinkRequired);
  const pendingLinkExpired = Boolean(location.state?.bakayiseLinkRequired && !pendingBakayiseLink);
  const centralEmail = pendingBakayiseLink?.email || String(location.state?.centralEmail || '').trim().toLowerCase();
  const isSignup = centralLinkRequired ? false : (signupLink?.token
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
    : pendingBakayiseLink?.returnTo || location.state?.returnTo || '/account';

  useEffect(() => {
    if (!initializing && user && signupLinkLoaded && !signupLink?.token && !centralLinkRequired) navigate(returnDestination, { replace: true });
  }, [centralLinkRequired, initializing, navigate, returnDestination, signupLink?.token, signupLinkLoaded, user]);

  async function run(action) {
    setBusy(true);
    setError('');
    setMessage('');
    clearAuthError();
    if (centralLinkRequired) setBakayiseAutoConnectSuppressed(true);
    try {
      const authResult = await action();
      if (centralLinkRequired) {
        const firebaseUser = authResult?.firebaseUser || auth?.currentUser;
        if (!firebaseUser || auth?.currentUser?.uid !== firebaseUser.uid) {
          throw new Error('The existing Uncedo customer session changed. Sign in again to connect it.');
        }
        await requireExistingCustomerProfile(firebaseUser);
        const linked = await connectExistingProductAccountToBakayise({ auth, user: firebaseUser });
        await refreshCustomerSession();
        clearPendingBakayiseProductLink();
        setPendingBakayiseLink(null);
        if (!signupLink?.token) {
          navigate(linked.returnTo || returnDestination, { replace: true });
          return;
        }
      }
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
      if (centralLinkRequired) setBakayiseAutoConnectSuppressed(false);
      setBusy(false);
    }
  }

  async function submitEmail(event) {
    event.preventDefault();
    if (isSignup) {
      await run(() => signUpWithEmail({ name, email, password, phoneNumber }));
    } else {
      await run(() => signInWithEmail({ email: centralLinkRequired ? centralEmail : email, password }));
    }
  }

  const title = isSignup ? 'Create your Uncedo account' : 'Welcome back';
  const startBrokerSignIn = async (action) => {
    setBusy(true); setError('');
    try {
      clearPendingBakayiseProductLink();
      setPendingBakayiseLink(null);
      const phone = String(signupLink?.phone || phoneNumber || '').replace(/[\s().-]/g, '');
      if (action === 'signup' && !/^\+[1-9]\d{7,14}$/.test(phone)) {
        throw new Error('Enter your WhatsApp number with its international country code before creating your account.');
      }
      startBakayiseBrokerSignIn({ action, returnTo: returnDestination, phoneNumber: phone });
    } catch (nextError) {
      setError(nextError?.message || 'Unable to open account access.');
      setBusy(false);
    }
  };

  return (
    <MainLayout>
      <main className="mx-auto grid min-h-[75vh] max-w-6xl items-center gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[0.9fr_1.1fr] lg:px-8">
        <section>
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-brand">Customer account</p>
          <h1 className="mt-3 text-4xl font-black tracking-tight text-zinc-900">{centralLinkRequired ? 'Connect your existing Uncedo account' : title}</h1>
          <p className="mt-4 max-w-xl text-zinc-600">
            Use your shared account to access Uncedo. If you opened a WhatsApp setup link, connect that chat to your Uncedo profile after you continue.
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
          {centralLinkRequired ? (
            <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
              {pendingLinkExpired
                ? 'This account connection expired. Continue with your Bakayise account again to restart it.'
                : `Bakayise is signed in${centralEmail ? ` as ${centralEmail}` : ''}. Sign in to your existing Uncedo customer account with the same verified email to connect your saved profile. This does not create another customer profile.`}
            </div>
          ) : null}
          {!signupLink?.token ? (
            <div className="mb-6 space-y-2">
              <button type="button" disabled={busy} onClick={() => startBrokerSignIn(isSignup ? 'signup' : 'signin')} className="flex w-full items-center justify-center gap-3 rounded-2xl bg-zinc-900 px-5 py-3 font-bold text-white transition hover:bg-zinc-800 disabled:opacity-60">
                {isSignup ? 'Create or use your shared account' : 'Continue to your account'}
              </button>
              <p className="text-center text-xs text-zinc-500">Your account is shared across Bakayise products. Existing Uncedo sessions connect automatically.</p>
            </div>
          ) : null}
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

          {isSignup && !signupLink?.token ? (
            <div className="space-y-4">
              <Field label="WhatsApp number" value={phoneNumber} onChange={setPhoneNumber} type="tel" autoComplete="tel" placeholder="+27 71 234 5678" required />
              <p className="text-xs leading-5 text-zinc-500">Your sign-in details are managed in the shared account. Uncedo will create your customer profile after you return and save this contact number.</p>
            </div>
          ) : null}

          {(!isSignup || signupLink?.token) ? (
            <details open={Boolean(signupLink?.token || centralLinkRequired)} className="rounded-2xl border border-zinc-200 p-4">
              <summary className="cursor-pointer text-sm font-semibold text-zinc-700">{signupLink?.token ? 'Use an Uncedo account to finish WhatsApp setup' : 'Use an existing Uncedo account'}</summary>
              <div className="mt-4 space-y-4">
                <form onSubmit={submitEmail} className="space-y-4">
                  {isSignup ? <Field label="Full name" value={name} onChange={setName} autoComplete="name" required /> : null}
                  {isSignup && !signupLink?.phone ? <Field label="WhatsApp number" value={phoneNumber} onChange={setPhoneNumber} type="tel" autoComplete="tel" placeholder="+27 71 234 5678" required /> : null}
                  {signupLink?.phone ? <Field label="WhatsApp number to link" value={signupLink.phone} onChange={() => {}} type="tel" autoComplete="tel" disabled /> : null}
                  <Field label="Email address" value={centralLinkRequired && centralEmail ? centralEmail : email} onChange={setEmail} type="email" autoComplete="email" readOnly={centralLinkRequired && Boolean(centralEmail)} required />
                  <Field label="Password" value={password} onChange={setPassword} type="password" autoComplete={isSignup ? 'new-password' : 'current-password'} required minLength={6} />
                  <button disabled={busy} className="w-full rounded-2xl bg-brand px-5 py-3 font-bold text-white transition hover:bg-brand-dark disabled:opacity-60">
                    {busy ? 'Please wait…' : isSignup ? 'Create account' : 'Sign in'}
                  </button>
                </form>
                {(!isSignup || signupLink?.token) ? (
                  <>
                    <div className="flex items-center gap-3 text-xs font-semibold uppercase tracking-wider text-zinc-400"><span className="h-px flex-1 bg-zinc-200" />existing account options<span className="h-px flex-1 bg-zinc-200" /></div>
                    <button type="button" disabled={busy || !googleAuthEnabled || (isSignup && !phoneNumber.trim())} onClick={() => run(() => signInWithGoogle(isSignup ? { phoneNumber } : {}))} className="flex w-full items-center justify-center gap-3 rounded-2xl border border-zinc-200 bg-white px-5 py-3 font-bold text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60">
                      <GoogleMark /> Continue with Google
                    </button>
                    {!googleAuthEnabled ? <p className="text-center text-xs text-zinc-500">Google sign-in is awaiting Firebase OAuth provider setup.</p> : null}
                  </>
                ) : null}
              </div>
            </details>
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

          <p className="mt-4 text-center text-xs leading-5 text-zinc-500">
            By continuing, you agree to Uncedo’s{' '}
            <Link className="font-semibold underline" to="/terms">Terms of Service</Link>,{' '}
            <Link className="font-semibold underline" to="/payment-pricing-policy">Payment Policy</Link>,{' '}
            <Link className="font-semibold underline" to="/refund-policy">Refund Policy</Link>, and acknowledge personal-information processing under POPIA in our{' '}
            <Link className="font-semibold underline" to="/privacy-policy">Privacy Policy &amp; POPIA Notice</Link>.
          </p>
          {!signupLink?.token ? (
            <p className="mt-6 text-center text-sm text-zinc-600">
              {centralLinkRequired ? 'Use the Bakayise button above to restart account connection if this session expires.' : (
                <>{isSignup ? 'Already registered?' : 'New to Uncedo?'}{' '}
                  <Link className="font-bold text-brand underline" to={isSignup ? '/sign-in' : '/sign-up'}>
                    {isSignup ? 'Sign in' : 'Create an account'}
                  </Link>
                </>
              )}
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
