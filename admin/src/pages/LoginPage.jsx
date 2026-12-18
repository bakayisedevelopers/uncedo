import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Lock, Mail } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { getFirebaseClients, hasFirebaseEnv, missingFirebaseEnvKeys } from '../firebase/config';
import { isUserAdmin } from '../utils/admin';
import {
  clearPendingBakayiseProductLink,
  connectExistingAdminAccountToBakayise,
  isBakayiseBrokerConfigured,
  readPendingBakayiseProductLink,
  setBakayiseAutoConnectSuppressed,
  startBakayiseBrokerSignIn,
} from '../services/bakayiseBrokerService';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [migrationComplete, setMigrationComplete] = useState(false);
  const [migrationReturnTo, setMigrationReturnTo] = useState('/dashboard');
  const [pendingLink, setPendingLink] = useState(() => readPendingBakayiseProductLink());
  const navigate = useNavigate();
  const location = useLocation();
  const {
    login,
    loginWithGoogle,
    isAuthenticated,
    setRememberMePreference,
  } = useAuth();
  const linkRequired = Boolean(pendingLink || location.state?.bakayiseLinkRequired);
  const pendingLinkExpired = Boolean(location.state?.bakayiseLinkRequired && !pendingLink);
  const centralEmail = pendingLink?.email || String(location.state?.centralEmail || '').trim().toLowerCase();
  const returnToParam = new URLSearchParams(location.search).get('returnTo')
    || pendingLink?.returnTo || location.state?.returnTo || location.state?.from || '/dashboard';
  const returnTo = returnToParam.startsWith('/') && !returnToParam.startsWith('//') ? returnToParam : '/dashboard';

  const finishSignIn = async (signIn) => {
    setError('');
    setIsSubmitting(true);
    setRememberMePreference(rememberMe);
    if (linkRequired) setBakayiseAutoConnectSuppressed(true);
    let productUser = null;
    try {
      const user = await signIn();
      productUser = user;
      if (linkRequired) {
        const signedInEmail = String(user.email || '').trim().toLowerCase();
        if (!centralEmail || signedInEmail !== centralEmail) {
          throw new Error('Sign in to the existing Uncedo Admin account with the same email as your verified Bakayise account. No accounts were linked.');
        }
        const clients = await getFirebaseClients();
        const linked = await connectExistingAdminAccountToBakayise({ auth: clients?.auth, user });
        const token = await linked.user.getIdTokenResult(true);
        if (!isUserAdmin(linked.user, token.claims || {})) {
          throw new Error('The connected Uncedo account does not have an existing server-issued admin permission. No admin access was granted.');
        }
        clearPendingBakayiseProductLink();
        setPendingLink(null);
        setMigrationReturnTo(linked.returnTo || returnTo);
        setMigrationComplete(true);
      } else {
        navigate(returnTo, { replace: true });
      }
    } catch (submissionError) {
      if (linkRequired && productUser) {
        const clients = await getFirebaseClients().catch(() => null);
        if (clients?.auth && clients.authModule?.signOut) {
          await clients.authModule.signOut(clients.auth).catch(() => null);
        }
      }
      setError(submissionError.message || 'Unable to sign in right now.');
    } finally {
      if (linkRequired) setBakayiseAutoConnectSuppressed(false);
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    await finishSignIn(() => login({ email: linkRequired ? centralEmail : email, password, rememberMe }));
  };

  const handleGoogleSignIn = async () => finishSignIn(() => loginWithGoogle({ rememberMe }));

  const handleBakayiseSignIn = () => {
    setError('');
    try {
      clearPendingBakayiseProductLink();
      setPendingLink(null);
      startBakayiseBrokerSignIn({ action: 'signin', returnTo });
    } catch (signInError) {
      setError(signInError.message || 'Unable to start Bakayise sign-in.');
    }
  };

  if (migrationComplete) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-dashboard-radial px-4 py-10">
        <section className="relative w-full max-w-lg rounded-[32px] border border-white/10 bg-ink-900/80 p-8 text-center text-white shadow-glow backdrop-blur sm:p-10">
          <img src="/admin-wordmark-light.png" alt="Uncedo Admin" className="mx-auto mb-6 h-11 w-auto object-contain" />
          <h1 className="text-2xl font-bold tracking-tight">Account connected</h1>
          <p className="mt-3 text-sm leading-6 text-ink-200">
            This Uncedo Admin account now uses Bakayise Central for future sign-ins. Your existing admin permission and workspace access have been preserved.
          </p>
          <button
            type="button"
            onClick={() => navigate(migrationReturnTo, { replace: true, state: {} })}
            className="mt-7 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-3.5 text-sm font-bold text-white transition hover:bg-brand-dark"
          >
            Continue to admin console
            <ArrowRight className="h-4 w-4" />
          </button>
        </section>
      </div>
    );
  }

  if (isAuthenticated && !linkRequired && !isSubmitting) {
    return <Navigate to={returnTo} replace />;
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-dashboard-radial px-4 py-10">
      <div className="absolute inset-0">
        <div className="absolute -left-16 top-0 h-72 w-72 rounded-full bg-brand/20 blur-3xl" />
        <div className="absolute -right-16 bottom-0 h-72 w-72 rounded-full bg-amber-500/20 blur-3xl" />
      </div>

      <div className="relative grid w-full max-w-6xl gap-6 lg:grid-cols-[1.1fr_0.9fr]">
        <div className="rounded-[32px] border border-white/10 bg-ink-900/80 p-8 shadow-glow backdrop-blur sm:p-10">
          <div className="inline-flex items-center">
            <img
              src="/admin-wordmark-light.png"
              alt="Uncedo Admin"
              referrerPolicy="no-referrer"
              className="h-11 w-auto shrink-0 object-contain"
            />
          </div>
          <h1 className="mt-5 max-w-xl text-4xl font-bold tracking-tight text-white sm:text-5xl">
            Review helpers, customers, and service photos from one console.
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-7 text-ink-200 sm:text-base">
            Approve or suspend helper services, inspect uploaded work pictures, and keep customer records visible for
            operations and support.
          </p>

          <div className="mt-8 grid gap-3 sm:grid-cols-3">
            {[
              ['Helper moderation', 'Approve or suspend helpers.'],
              ['Service control', 'Review individual offering photos.'],
              ['Customer insight', 'See profile and location data.'],
            ].map(([title, copy]) => (
              <div key={title} className="rounded-[24px] border border-white/10 bg-white/5 p-4">
                <p className="text-sm font-bold text-white">{title}</p>
                <p className="mt-1 text-sm leading-6 text-ink-200">{copy}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-[32px] border border-white/10 bg-white/5 p-6 shadow-glow backdrop-blur sm:p-8">
          <h2 className="text-2xl font-bold tracking-tight text-white">{linkRequired ? 'Connect your Uncedo Admin account' : 'Sign in'}</h2>
          <p className="mt-2 text-sm text-ink-200">
            {linkRequired
              ? `Bakayise is signed in${centralEmail ? ` as ${centralEmail}` : ''}. Sign in to the existing Uncedo Admin account with that same verified email to connect it. Bakayise does not grant admin permissions.`
              : 'Sign in with Bakayise, or use an existing Uncedo Admin account.'}
          </p>
          {pendingLinkExpired ? (
            <div className="mt-4 rounded-2xl border border-amber-400/20 bg-amber-400/10 p-4 text-sm text-amber-100">
              This account connection expired. Continue with Bakayise again to start a fresh, verified connection.
            </div>
          ) : null}

          {!hasFirebaseEnv ? (
            <div className="mt-5 rounded-2xl border border-amber-400/20 bg-amber-400/10 p-4 text-sm text-amber-100">
              Missing Firebase environment variables: {missingFirebaseEnvKeys.join(', ')}.
            </div>
          ) : null}

          {isBakayiseBrokerConfigured() ? (
            <button
              type="button"
              onClick={handleBakayiseSignIn}
              disabled={isSubmitting}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-2xl border border-brand/50 bg-brand/10 px-4 py-3.5 text-sm font-bold text-white transition hover:bg-brand/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Continue with Bakayise
            </button>
          ) : (
            <div className="mt-6 rounded-2xl border border-amber-400/20 bg-amber-400/10 p-4 text-sm text-amber-100">
              Bakayise sign-in is not configured for this Admin build.
            </div>
          )}

          <div className="my-5 flex items-center gap-3 text-xs text-ink-300">
            <span className="h-px flex-1 bg-white/10" />
            EXISTING ADMIN ACCOUNT
            <span className="h-px flex-1 bg-white/10" />
          </div>

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isSubmitting || !hasFirebaseEnv || pendingLinkExpired}
            className="inline-flex w-full items-center justify-center gap-3 rounded-2xl border border-white/15 bg-white px-4 py-3.5 text-sm font-bold text-ink-900 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span aria-hidden="true" className="text-lg font-black text-[#4285F4]">G</span>
            {isSubmitting ? 'Checking account…' : 'Continue with Google'}
          </button>

          <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
            <label className="block">
              <span className="mb-2 block text-sm font-bold text-white">Email address</span>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" />
                <input
                  type="email"
                  autoComplete="email"
                  required
                  value={linkRequired && centralEmail ? centralEmail : email}
                  onChange={(event) => setEmail(event.target.value)}
                  readOnly={linkRequired && Boolean(centralEmail)}
                  className="w-full rounded-2xl border border-white/10 bg-ink-950/60 py-3 pl-11 pr-4 text-white outline-none transition placeholder:text-ink-400 focus:border-brand focus:ring-2 focus:ring-brand/30"
                  placeholder="admin@company.com"
                />
              </div>
            </label>

            <label className="block">
              <span className="mb-2 block text-sm font-bold text-white">Password</span>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" />
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="w-full rounded-2xl border border-white/10 bg-ink-950/60 py-3 pl-11 pr-4 text-white outline-none transition placeholder:text-ink-400 focus:border-brand focus:ring-2 focus:ring-brand/30"
                  placeholder="Password"
                />
              </div>
            </label>

            <label className="flex items-center gap-2 text-sm text-ink-200">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(event) => setRememberMe(event.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-transparent text-brand focus:ring-brand"
              />
              Remember this device
            </label>

            {error ? (
              <div className="rounded-2xl border border-rose-400/20 bg-rose-400/10 p-4 text-sm text-rose-100">
                {error}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={isSubmitting || pendingLinkExpired}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-3.5 text-sm font-bold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? 'Signing in...' : 'Open admin console'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
          <p className="mt-4 text-center text-xs leading-relaxed text-ink-300">Bakayise sign-in only connects an identity. Uncedo Admin access still requires an existing server-issued admin permission.</p>
        </div>
      </div>
    </div>
  );
}
