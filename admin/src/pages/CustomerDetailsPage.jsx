import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BadgeCheck, Check, Copy, MapPin, MessageSquare, RefreshCw, ShieldAlert } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui';
import {
  getCustomerProfileDetails,
  listRatingAccountSummaries,
  listRecentServiceRequests,
  listRewardAccountSummaries,
  updateCustomerModeration,
  updateCustomerVerifyingStatus,
} from '../services/adminService';
import { matchCustomerRequests } from '../utils/adminDirectory';
import {
  customerPrimaryAddress,
  extractCoordinatesLabel,
  formatCount,
  formatCurrencyZar,
  formatDateTime,
  formatRelativeTime,
  formatRequestStatusLabel,
  formatShortDate,
  requestStatusTextClass,
} from '../utils/adminFormat';

function CustomerDetailsSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading customer details">
      <div className="h-[136px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((slot) => (
          <div key={slot} className="h-[98px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
        <div className="h-[420px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        <div className="h-[420px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      </div>
    </div>
  );
}

export default function CustomerDetailsPage() {
  const { customerId } = useParams();
  const decodedCustomerId = useMemo(() => {
    try {
      return decodeURIComponent(customerId || '');
    } catch {
      return customerId || '';
    }
  }, [customerId]);

  const [customer, setCustomer] = useState(null);
  const [requests, setRequests] = useState([]);
  const [rewardAccount, setRewardAccount] = useState(null);
  const [ratingAccount, setRatingAccount] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [copiedId, setCopiedId] = useState(false);
  const [confirmSuspendOpen, setConfirmSuspendOpen] = useState(false);

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const [profileRes, requestsRes, rewardRes, ratingRes] = await Promise.allSettled([
        getCustomerProfileDetails(decodedCustomerId),
        listRecentServiceRequests(250),
        listRewardAccountSummaries(),
        listRatingAccountSummaries(),
      ]);

      if (profileRes.status === 'rejected') {
        throw profileRes.reason || new Error('Unable to load customer profile.');
      }

      const profile = profileRes.value || null;
      setCustomer(profile);
      setRequests(requestsRes.status === 'fulfilled' ? requestsRes.value : []);

      if (profile) {
        const rewardMap = rewardRes.status === 'fulfilled' ? rewardRes.value : new Map();
        const ratingMap = ratingRes.status === 'fulfilled' ? ratingRes.value : new Map();
        setRewardAccount(rewardMap.get(profile.uid) || null);
        setRatingAccount(ratingMap.get(profile.uid) || null);
      } else {
        setRewardAccount(null);
        setRatingAccount(null);
      }
    } catch (error) {
      setLoadError(error?.message || 'Unable to load customer details.');
    } finally {
      setIsLoading(false);
    }
  }, [decodedCustomerId]);

  useEffect(() => {
    load();
  }, [load]);

  const matchedRequests = useMemo(
    () => (customer ? matchCustomerRequests(customer, requests) : []),
    [customer, requests],
  );

  const handleCopyUid = async () => {
    if (!customer?.uid || !navigator?.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(customer.uid);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const handleToggleSuspended = async () => {
    if (!customer || customer.isGuest) return;
    const isCurrentlySuspended = Boolean(customer.suspended || customer.adminStatus === 'suspended');
    setIsMutating(true);
    setActionError('');
    try {
      await updateCustomerModeration(customer.uid, {
        suspended: !isCurrentlySuspended,
        adminStatus: isCurrentlySuspended ? 'active' : 'suspended',
      });
      setConfirmSuspendOpen(false);
      await load();
    } catch (error) {
      setActionError(error?.message || 'Unable to update customer account status.');
    } finally {
      setIsMutating(false);
    }
  };

  const handleToggleVerifyingCustomer = async () => {
    if (!customer) return;
    const nextValue = !Boolean(customer.verifyingCustomer);
    setIsMutating(true);
    setActionError('');
    try {
      const updated = await updateCustomerVerifyingStatus({
        uid: customer.uid,
        identityId: customer.identityId,
        isGuest: Boolean(customer.isGuest),
        verifyingCustomer: nextValue,
      });
      if (updated) {
        setCustomer(updated);
      } else {
        await load();
      }
    } catch (error) {
      setActionError(error?.message || 'Unable to update Verifying Customer status.');
    } finally {
      setIsMutating(false);
    }
  };

  if (isLoading && !customer) {
    return <CustomerDetailsSkeleton />;
  }

  if (!customer && !isLoading) {
    return (
      <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
        <p className="text-base font-semibold text-white">Customer not found</p>
        <p className="mt-1 text-sm text-slate-400">
          {loadError || 'This customer or WhatsApp guest profile is not available in the directory.'}
        </p>
        <Link
          to="/customers"
          className="mt-5 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/10"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to customers
        </Link>
      </div>
    );
  }

  const isGuest = Boolean(customer.isGuest);
  const isSuspended = Boolean(customer.suspended || customer.adminStatus === 'suspended');
  const isBusiness = Boolean(
    String(customer.customerProfile?.customerType || '').trim().toLowerCase() === 'business'
    || customer.customerProfile?.businessName,
  );
  const hasLinkedWhatsApp = !isGuest && customer.whatsappLinked && Boolean(customer.whatsappPhoneNumber);
  const displayName = (
    customer.fullName
    || customer.displayName
    || customer.whatsappPreferredName
    || customer.whatsappProfileName
    || customer.email
    || customer.whatsappPhoneNumber
    || customer.phoneNumber
    || 'Unnamed customer'
  );
  const walletBalance = Number(customer.wallet?.balance || 0) || 0;
  const lastActivitySource = customer.whatsappLastSeenAtMs || customer.updatedAt || customer.lastActiveAt || customer.createdAt;
  const coordinates = extractCoordinatesLabel(customer);
  const primaryAddress = customerPrimaryAddress(customer);

  return (
    <div className="space-y-6">
      {/* Top Bar: Breadcrumb + Actions */}
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1.5">
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-slate-400">
            <Link to="/customers" className="text-teal-300 hover:underline">
              Customers
            </Link>
            <span aria-hidden="true">/</span>
            <span className="truncate text-slate-300">{displayName}</span>
          </nav>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
            <span className={isSuspended ? 'font-semibold text-rose-400' : 'font-semibold text-emerald-400'}>
              {isSuspended ? 'Suspended' : 'Active'}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className={isGuest ? 'font-semibold text-amber-300' : 'font-semibold text-slate-200'}>
              {isGuest ? 'WhatsApp guest (No Firebase account)' : 'Non-guest registered user'}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            {isGuest ? (
              <span className="font-mono text-teal-300 tabular-nums">
                WhatsApp {customer.whatsappPhoneNumber || 'number unavailable'}
              </span>
            ) : hasLinkedWhatsApp ? (
              <span className="font-mono text-emerald-400 tabular-nums">
                WhatsApp linked · {customer.whatsappPhoneNumber}
              </span>
            ) : (
              <span className="text-slate-400">WhatsApp not linked</span>
            )}
            {customer.verifyingCustomer ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="inline-flex items-center gap-1 rounded-md border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[11px] font-semibold text-teal-200">
                  <BadgeCheck className="h-3 w-3" />
                  Verifying Customer
                </span>
              </>
            ) : null}
          </div>

          <h1 className="truncate text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            {displayName}
          </h1>

          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums">
            <span>{isBusiness ? 'Business customer' : 'Personal customer'}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>Joined {formatShortDate(customer.createdAt)}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>Last activity {formatRelativeTime(lastActivitySource)}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Link
            to="/customers"
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to customers
          </Link>

          <Link
            to={`/customers/${encodeURIComponent(customer.uid)}/messages`}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-teal-400/25 bg-teal-500/10 px-3.5 py-2 text-xs font-semibold text-teal-200 transition hover:bg-teal-500/20"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            WhatsApp messages
          </Link>

          <button
            type="button"
            disabled={isMutating}
            onClick={handleToggleVerifyingCustomer}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold transition disabled:opacity-60 ${
              customer.verifyingCustomer
                ? 'border-teal-400/40 bg-teal-500/20 text-teal-100 hover:bg-teal-500/30'
                : 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
            }`}
          >
            <BadgeCheck className="h-3.5 w-3.5" />
            {customer.verifyingCustomer ? 'Verifying Customer: On' : 'Mark Verifying Customer'}
          </button>

          <button
            type="button"
            onClick={handleCopyUid}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-ink-800/80 px-3.5 py-2 font-mono text-xs text-slate-300 transition hover:border-white/20 hover:text-white"
            title={customer.uid}
          >
            {copiedId ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
            <span>{copiedId ? 'Copied ID' : `${customer.uid.slice(0, 14)}…`}</span>
          </button>

          {!isGuest ? (
            <button
              type="button"
              disabled={isMutating}
              onClick={() => {
                setActionError('');
                if (isSuspended) {
                  handleToggleSuspended();
                } else {
                  setConfirmSuspendOpen(true);
                }
              }}
              className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold transition disabled:opacity-60 ${
                isSuspended
                  ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                  : 'border-rose-400/25 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              {isSuspended ? 'Restore account' : 'Suspend account'}
            </button>
          ) : null}

          <button
            type="button"
            onClick={load}
            disabled={isLoading}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      {loadError || actionError ? (
        <div role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {actionError || loadError}
        </div>
      ) : null}

      {/* 4-Column Metric Strip */}
      <section aria-label="Customer financial and engagement metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Wallet balance</p>
          <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${walletBalance < 0 ? 'text-rose-400' : 'text-white'}`}>
            {formatCurrencyZar(walletBalance)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
            Free minutes: {formatCount(customer.freeMinutesRemaining || 0)}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Service requests</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {formatCount(matchedRequests.length)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
            {formatCount(rewardAccount?.eligibleCompletedPaidBookings || 0)} eligible paid bookings
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Reward points</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {formatCount(rewardAccount?.pointsBalance ?? customer.rewards?.points ?? 0)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400">
            Tier: {rewardAccount?.membershipLevel || 'Standard'}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Customer rating</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {ratingAccount?.overallCount ? ratingAccount.overallAverage.toFixed(1) : '—'}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
            {ratingAccount?.overallCount
              ? `Based on ${formatCount(ratingAccount.overallCount)} review${ratingAccount.overallCount === 1 ? '' : 's'}`
              : 'No customer ratings yet'}
          </p>
        </div>
      </section>

      {/* Main Two-Column Profile & Activity Workspace */}
      <section className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr] xl:items-start">
        {/* Left: Single-Elevation Profile Panel divided by Hairlines */}
        <div className="divide-y divide-white/8 rounded-2xl border border-white/10 bg-ink-800/75">
          <div className="p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">Identity & WhatsApp linkage</h2>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  to={`/customers/${encodeURIComponent(customer.uid)}/messages`}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-300 hover:underline"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  View messages
                </Link>
                {customer.activeSupportTicketId ? (
                  <Link
                    to="/support"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:underline"
                  >
                    Support inbox
                  </Link>
                ) : null}
              </div>
            </div>

            <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-slate-400">User classification</dt>
                <dd className={`mt-1 text-sm font-medium ${isGuest ? 'text-amber-300' : 'text-emerald-400'}`}>
                  {isGuest ? 'WhatsApp guest (No Firebase account)' : 'Non-guest (Registered Firebase user)'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">WhatsApp link status</dt>
                <dd className={`mt-1 text-sm font-medium ${
                  isGuest
                    ? 'text-teal-300'
                    : hasLinkedWhatsApp
                      ? 'text-emerald-400'
                      : 'text-slate-400'
                }`}
                >
                  {isGuest
                    ? 'Guest WhatsApp session'
                    : hasLinkedWhatsApp
                      ? `Linked${customer.whatsappVerified ? ' & verified' : ''}`
                      : 'Not linked to WhatsApp'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">WhatsApp number</dt>
                <dd className="mt-1 font-mono text-sm text-white tabular-nums">
                  {customer.whatsappPhoneNumber || 'Not linked'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">App phone number</dt>
                <dd className="mt-1 font-mono text-sm text-white tabular-nums">
                  {customer.phoneNumber || 'Not set'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Email</dt>
                <dd className="mt-1 break-all text-sm text-white">
                  {customer.email || (isGuest ? 'Not applicable (Guest)' : 'Not set')}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">WhatsApp profile / preferred name</dt>
                <dd className="mt-1 text-sm text-white">
                  {[customer.whatsappPreferredName, customer.whatsappProfileName]
                    .filter(Boolean)
                    .filter((v, idx, arr) => arr.indexOf(v) === idx)
                    .join(' · ') || 'Not recorded'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">WhatsApp identity ID</dt>
                <dd className="mt-1 break-all font-mono text-xs text-slate-300">
                  {customer.identityId || 'None'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Customer / principal ID</dt>
                <dd className="mt-1 break-all font-mono text-xs text-slate-300">
                  {customer.uid}
                </dd>
              </div>
            </dl>
          </div>

          <div className="p-6">
            <h2 className="text-sm font-semibold text-white">Addresses & discovery</h2>
            <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <dt className="text-xs text-slate-400">Primary service address</dt>
                <dd className="mt-1 text-sm text-white">{primaryAddress || 'Not recorded'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Home address & city</dt>
                <dd className="mt-1 text-sm text-white">
                  {[customer.homeAddress, customer.city].filter(Boolean).join(' · ') || 'Not set'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Saved coordinates</dt>
                <dd className="mt-1 flex items-center gap-1.5 font-mono text-sm text-slate-200 tabular-nums">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span>{coordinates || 'Not captured'}</span>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Discovery source</dt>
                <dd className="mt-1 text-sm text-white">{customer.customerProfile?.discoverySource || 'Not recorded'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Referral code</dt>
                <dd className="mt-1 font-mono text-sm text-white">{customer.referralCode || customer.referralSlug || 'None'}</dd>
              </div>
            </dl>
          </div>

          <div className="p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">Verifying Customer role</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Allows this customer on WhatsApp to book nearby unverified helpers for free (R0) verification jobs and approve their service options via rating & work photos.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(customer.verifyingCustomer)}
                disabled={isMutating}
                onClick={handleToggleVerifyingCustomer}
                className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border transition disabled:opacity-50 ${
                  customer.verifyingCustomer
                    ? 'border-teal-400/50 bg-teal-500'
                    : 'border-white/15 bg-white/10'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                    customer.verifyingCustomer ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="p-6">
            <h2 className="text-sm font-semibold text-white">Profile attributes</h2>
            <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-slate-400">Account type</dt>
                <dd className="mt-1 text-sm text-white">{customer.customerProfile?.accountType || (isGuest ? 'WhatsApp Guest' : 'Standard')}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Customer segment</dt>
                <dd className="mt-1 text-sm text-white">{isBusiness ? 'Business' : 'Personal'}</dd>
              </div>
              {customer.whatsappOnboardingStage ? (
                <div>
                  <dt className="text-xs text-slate-400">WhatsApp onboarding stage</dt>
                  <dd className="mt-1 font-mono text-xs text-slate-200">{customer.whatsappOnboardingStage}</dd>
                </div>
              ) : null}
              {Array.isArray(customer.whatsappGuestPrincipalIds) && customer.whatsappGuestPrincipalIds.length > 0 && !isGuest ? (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-400">Merged WhatsApp guest principal IDs</dt>
                  <dd className="mt-1 break-all font-mono text-xs text-slate-300">
                    {customer.whatsappGuestPrincipalIds.join(', ')}
                  </dd>
                </div>
              ) : null}
              {customer.customerProfile?.businessName ? (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-400">Business details</dt>
                  <dd className="mt-1 text-sm text-white">
                    {[
                      customer.customerProfile.businessName,
                      customer.customerProfile.businessCategory,
                      customer.customerProfile.businessEmail,
                    ].filter(Boolean).join(' · ')}
                  </dd>
                </div>
              ) : null}
              {customer.customerProfile?.preferredServiceCategories?.length ? (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-400">Preferred categories</dt>
                  <dd className="mt-1 text-sm text-white">
                    {customer.customerProfile.preferredServiceCategories.join(', ')}
                  </dd>
                </div>
              ) : null}
              {(customer.studentProfile?.grade || customer.studentProfile?.curriculum) ? (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-400">Student profile</dt>
                  <dd className="mt-1 text-sm text-white">
                    {[
                      customer.studentProfile.grade ? `Grade ${customer.studentProfile.grade}` : '',
                      customer.studentProfile.curriculum,
                    ].filter(Boolean).join(' · ')}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>

        {/* Right: Service Request History */}
        <div className="rounded-2xl border border-white/10 bg-ink-800/75 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-4">
            <div>
              <h2 className="text-sm font-semibold text-white">Service requests history</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Includes bookings made directly or via linked WhatsApp guest sessions
              </p>
            </div>
            <span className="font-mono text-xs text-slate-300 tabular-nums">
              {formatCount(matchedRequests.length)} total
            </span>
          </div>

          {matchedRequests.length ? (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-slate-400">
                  <tr>
                    <th className="py-2.5 pr-3 font-medium">Service</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-3 py-2.5 font-medium">Payment</th>
                    <th className="px-3 py-2.5 text-right font-medium">Amount</th>
                    <th className="py-2.5 pl-3 text-right font-medium">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {matchedRequests.map((req) => (
                    <tr key={req.id}>
                      <td className="py-3 pr-3">
                        <p className="font-medium text-white">
                          {req.serviceName}
                          {req.selectedOptionTitle ? ` · ${req.selectedOptionTitle}` : ''}
                        </p>
                        <p className="mt-0.5 text-slate-400">
                          {req.helperName ? (
                            req.helperId ? (
                              <Link to={`/helpers/${req.helperId}`} className="text-teal-300 hover:underline">
                                Helper: {req.helperName}
                              </Link>
                            ) : `Helper: ${req.helperName}`
                          ) : 'Unassigned'}
                          {req.serviceAddress ? ` · ${req.serviceAddress}` : ''}
                        </p>
                      </td>
                      <td className={`px-3 py-3 font-medium whitespace-nowrap ${requestStatusTextClass(req.status)}`}>
                        {formatRequestStatusLabel(req.status)}
                      </td>
                      <td className="px-3 py-3 text-slate-300 whitespace-nowrap">
                        {req.paymentStatus ? req.paymentStatus.replace(/_/g, ' ') : 'pending'}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-white tabular-nums whitespace-nowrap">
                        {req.totalAmount > 0 ? formatCurrencyZar(req.totalAmount) : '—'}
                      </td>
                      <td className="py-3 pl-3 text-right font-mono text-slate-400 tabular-nums whitespace-nowrap">
                        {formatDateTime(req.updatedAtMs || req.createdAtMs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-4 text-xs text-slate-400">
              No recent service requests matched this customer or guest session.
            </p>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={confirmSuspendOpen}
        title="Suspend customer account?"
        description={`Suspending ${displayName} blocks active bookings while retaining their profile and request history.`}
        confirmLabel="Suspend account"
        tone="danger"
        isBusy={isMutating}
        errorMessage={actionError}
        onConfirm={handleToggleSuspended}
        onCancel={() => setConfirmSuspendOpen(false)}
      />
    </div>
  );
}
