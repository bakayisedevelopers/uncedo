import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FlaskConical,
  Image as ImageIcon,
  MessageSquare,
  Pause,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui';
import {
  bulkUpdateHelperServiceStatus,
  flattenProviderServices,
  getHelperPoliceClearanceReview,
  getHelperPoliceClearanceViewUrl,
  listHelperProfiles,
  listHelperWalletSummaries,
  listRatingAccountSummaries,
  listRewardAccountSummaries,
  removeHelperServiceOffering,
  reviewHelperPoliceClearance,
  updateHelperModeration,
  updateHelperServiceStatus,
} from '../services/adminService';
import {
  formatCount,
  formatCurrencyZar,
  formatDateTime,
  formatRelativeTime,
  formatShortDate,
  resolveHelperAccountMeta,
  resolveHelperAgreementMeta,
  resolveHelperClearanceMeta,
} from '../utils/adminFormat';
import {
  groupRowsByService,
  isPendingServiceOfferingStatus,
} from '../utils/moderationView';

function offeringStatusClass(status = '') {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'approved' || normalized === 'verified') return 'text-emerald-400';
  if (normalized === 'pending' || normalized === 'review') return 'text-amber-400';
  if (normalized === 'rejected') return 'text-rose-400';
  return 'text-slate-300';
}

function offeringStatusLabel(status = '') {
  const normalized = String(status || '').trim().toLowerCase();
  if (!normalized) return 'Pending';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1).replace(/_/g, ' ');
}

function HelperDetailsSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading helper details">
      <div className="h-[144px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((slot) => (
          <div key={slot} className="h-[98px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[0.95fr_1.35fr]">
        <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      </div>
    </div>
  );
}

function OfferingWorkPhoto({ picture, serviceName }) {
  const [failed, setFailed] = useState(false);

  return (
    <a
      href={picture.uri}
      target="_blank"
      rel="noreferrer"
      className="group overflow-hidden rounded-xl border border-white/10 bg-ink-900/70 transition hover:border-white/20"
    >
      {failed ? (
        <div className="flex h-36 w-full flex-col items-center justify-center gap-1.5 bg-ink-900/90 text-xs text-slate-400">
          <ImageIcon className="h-5 w-5 text-slate-500" />
          <span>Preview unavailable</span>
        </div>
      ) : (
        <img
          src={picture.uri}
          alt={serviceName || 'Helper service submission'}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-36 w-full object-cover transition duration-200 group-hover:scale-[1.02]"
        />
      )}
      <div className="flex items-center justify-between gap-2 border-t border-white/8 px-3 py-2 text-xs text-slate-400">
        <span className="font-mono tabular-nums">
          {picture.uploadedAt ? formatShortDate(picture.uploadedAt, 'Uploaded') : 'Uploaded'}
        </span>
        <span className="inline-flex items-center gap-1 text-slate-300 group-hover:text-white">
          Open
          <ExternalLink className="h-3 w-3" />
        </span>
      </div>
    </a>
  );
}

export default function HelperDetailsPage() {
  const { helperId } = useParams();
  const [searchParams] = useSearchParams();
  const focusedServiceId = searchParams.get('serviceId') || '';

  const [helpers, setHelpers] = useState([]);
  const [walletSummary, setWalletSummary] = useState(null);
  const [ratingSummary, setRatingSummary] = useState(null);
  const [rewardSummary, setRewardSummary] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [copiedId, setCopiedId] = useState(false);

  const [clearanceReview, setClearanceReview] = useState(null);
  const [isClearanceLoading, setIsClearanceLoading] = useState(false);
  const [clearanceError, setClearanceError] = useState('');
  const [openingClearanceSubmissionId, setOpeningClearanceSubmissionId] = useState('');
  const [replacementReasonOpen, setReplacementReasonOpen] = useState(false);
  const [replacementReason, setReplacementReason] = useState('');
  const [manualSuspensionNotes, setManualSuspensionNotes] = useState('');
  const [pendingRemovalRow, setPendingRemovalRow] = useState(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const [helpersRes, walletRes, ratingRes, rewardRes] = await Promise.allSettled([
        listHelperProfiles(),
        listHelperWalletSummaries(),
        listRatingAccountSummaries(),
        listRewardAccountSummaries(),
      ]);

      if (helpersRes.status === 'rejected') {
        throw helpersRes.reason || new Error('Unable to load helper details.');
      }

      const list = helpersRes.value || [];
      setHelpers(list);
      const matched = list.find((item) => item.uid === helperId) || null;
      if (matched) {
        const walletMap = walletRes.status === 'fulfilled' ? walletRes.value : new Map();
        const ratingMap = ratingRes.status === 'fulfilled' ? ratingRes.value : new Map();
        const rewardMap = rewardRes.status === 'fulfilled' ? rewardRes.value : new Map();
        setWalletSummary(walletMap.get(matched.uid) || { balance: Number(matched.wallet?.balance || 0) || 0, reconciliationBlocked: false });
        setRatingSummary(ratingMap.get(matched.uid) || null);
        setRewardSummary(rewardMap.get(matched.uid) || null);
      }
    } catch (error) {
      setLoadError(error?.message || 'Unable to load helper profile.');
    } finally {
      setIsLoading(false);
    }
  }, [helperId]);

  useEffect(() => {
    load();
  }, [load]);

  const selected = useMemo(
    () => helpers.find((item) => item.uid === helperId) || null,
    [helperId, helpers],
  );

  const refreshClearanceReview = useCallback(async (uid) => {
    if (!uid) return;
    setIsClearanceLoading(true);
    setClearanceError('');
    try {
      setClearanceReview(await getHelperPoliceClearanceReview(uid));
    } catch (error) {
      setClearanceError(error?.message || 'Police-clearance review information is unavailable.');
    } finally {
      setIsClearanceLoading(false);
    }
  }, []);

  useEffect(() => {
    const uid = selected?.uid || '';
    if (!uid) {
      setClearanceReview(null);
      return undefined;
    }
    let active = true;
    setIsClearanceLoading(true);
    setClearanceError('');
    getHelperPoliceClearanceReview(uid)
      .then((result) => { if (active) setClearanceReview(result); })
      .catch((error) => { if (active) setClearanceError(error?.message || 'Police-clearance review information is unavailable.'); })
      .finally(() => { if (active) setIsClearanceLoading(false); });
    return () => { active = false; };
  }, [selected?.uid]);

  const serviceRows = useMemo(() => flattenProviderServices(selected ? [selected] : []), [selected]);
  const serviceGroups = useMemo(() => groupRowsByService(serviceRows), [serviceRows]);
  const pendingCount = useMemo(
    () => serviceRows.filter((row) => isPendingServiceOfferingStatus(row.offeringStatus)).length,
    [serviceRows],
  );
  const approvedCount = useMemo(
    () => serviceRows.filter((row) => row.offeringStatus === 'approved' && row.offeringActive !== false).length,
    [serviceRows],
  );

  const handleCopyUid = async () => {
    if (!selected?.uid || !navigator?.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(selected.uid);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const applyProviderPatch = async (updates) => {
    if (!selected?.uid) return;
    setIsMutating(true);
    setActionError('');
    try {
      await updateHelperModeration(selected.uid, updates);
      await load();
    } catch (error) {
      setActionError(error?.message || 'Unable to update helper moderation status.');
    } finally {
      setIsMutating(false);
    }
  };

  const applyServiceOfferingPatch = async (row, updates) => {
    setIsMutating(true);
    setActionError('');
    try {
      await updateHelperServiceStatus({
        uid: row.providerUid,
        serviceId: row.serviceId,
        serviceName: row.serviceName,
        optionId: row.optionId || '',
        optionTitle: row.optionTitle || '',
        offeringId: row.offeringId,
        updates,
      });
      await load();
    } catch (error) {
      setActionError(error?.message || 'Unable to update service offering status.');
    } finally {
      setIsMutating(false);
    }
  };

  const applyBulkServiceApprove = async (group) => {
    if (!selected?.uid || !group?.rows?.length) return;
    setIsMutating(true);
    setActionError('');
    try {
      await bulkUpdateHelperServiceStatus({
        uid: selected.uid,
        serviceId: group.serviceId,
        serviceName: group.serviceName,
        offerings: group.rows,
        updates: { status: 'approved', active: true, verified: true },
      });
      await load();
    } catch (error) {
      setActionError(error?.message || 'Unable to approve all service options.');
    } finally {
      setIsMutating(false);
    }
  };

  const confirmRemoveServiceOffering = async () => {
    const row = pendingRemovalRow;
    if (!row) return;
    setIsMutating(true);
    setActionError('');
    try {
      await removeHelperServiceOffering({
        uid: row.providerUid,
        serviceId: row.serviceId,
        serviceName: row.serviceName,
        optionId: row.optionId || '',
        optionTitle: row.optionTitle || '',
        offeringId: row.offeringId,
      });
      setPendingRemovalRow(null);
      await load();
    } catch (error) {
      setActionError(error?.message || 'Unable to remove service offering.');
    } finally {
      setIsMutating(false);
    }
  };

  const openPoliceClearanceSubmission = async (submissionId = '') => {
    if (!selected?.uid) return;
    setOpeningClearanceSubmissionId(submissionId || '__latest__');
    setClearanceError('');
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      setClearanceError('Allow pop-ups for the admin site to open this private document.');
      setOpeningClearanceSubmissionId('');
      return;
    }
    popup.opener = null;
    try {
      const result = await getHelperPoliceClearanceViewUrl(selected.uid, submissionId);
      if (!result?.url) throw new Error('The document is not available.');
      popup.location = result.url;
    } catch (error) {
      popup.close();
      setClearanceError(error?.message || 'Unable to open the police-clearance document.');
    } finally {
      setOpeningClearanceSubmissionId('');
    }
  };

  const applyPoliceClearanceReview = async (decision, reason = '') => {
    if (!selected?.uid) return;
    setIsMutating(true);
    setClearanceError('');
    try {
      await reviewHelperPoliceClearance(selected.uid, decision, String(reason || '').trim());
      setReplacementReasonOpen(false);
      setReplacementReason('');
      await load();
      await refreshClearanceReview(selected.uid);
    } catch (error) {
      setClearanceError(error?.message || 'Unable to update police-clearance review.');
    } finally {
      setIsMutating(false);
    }
  };

  if (isLoading && !selected) {
    return <HelperDetailsSkeleton />;
  }

  if (!selected && !isLoading) {
    return (
      <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
        <p className="text-base font-semibold text-white">Helper not found</p>
        <p className="mt-1 text-sm text-slate-400">
          {loadError || 'This helper profile is not available in the live directory yet.'}
        </p>
        <Link
          to="/helpers"
          className="mt-5 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/10"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to helpers
        </Link>
      </div>
    );
  }

  const displayName = selected.fullName || selected.displayName || selected.email || selected.uid;
  const accountMeta = resolveHelperAccountMeta(selected);
  const agreementMeta = resolveHelperAgreementMeta(selected);
  const clearanceMeta = resolveHelperClearanceMeta({
    ...selected,
    policeClearanceStatus: clearanceReview?.status || selected.policeClearanceStatus,
  });
  const isOnline = String(selected.onlineStatus || '').trim().toLowerCase() === 'online';
  const hasLinkedWhatsApp = Boolean(selected.whatsappLinked && selected.whatsappPhoneNumber);
  const rawClearanceStatus = clearanceReview?.status || selected.policeClearanceStatus || 'missing';
  const clearanceDisplayLabel = rawClearanceStatus === 'missing' && clearanceReview?.required === false
    ? 'Not required'
    : clearanceMeta.label;
  const walletBalance = Number(walletSummary?.balance ?? selected.wallet?.balance ?? 0) || 0;

  return (
    <div className="space-y-6">
      {/* Top Bar: Breadcrumb & Primary Navigation */}
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1.5">
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-slate-400">
            <Link to="/helpers" className="text-teal-300 hover:underline">
              Helpers
            </Link>
            <span aria-hidden="true">/</span>
            <span className="truncate text-slate-300">{displayName}</span>
          </nav>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
            <span className={`font-semibold ${accountMeta.textClass}`}>{accountMeta.label}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className={isOnline ? 'font-medium text-emerald-400' : 'text-slate-400'}>
              {isOnline ? 'Online' : 'Offline'}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            {hasLinkedWhatsApp ? (
              <span className="font-mono text-emerald-400 tabular-nums">
                WhatsApp linked · {selected.whatsappPhoneNumber}
              </span>
            ) : (
              <span className="text-slate-400">WhatsApp not linked</span>
            )}
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className={agreementMeta.textClass}>{agreementMeta.label}</span>
            {selected.isTester ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-semibold text-amber-300">Tester mode</span>
              </>
            ) : null}
          </div>

          <h1 className="truncate text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            {displayName}
          </h1>

          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums">
            <span>{selected.businessName || (selected.providerType === 'business' ? 'Business helper' : 'Individual helper')}</span>
            {selected.city ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>{selected.city}</span>
              </>
            ) : null}
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>Joined {formatShortDate(selected.createdAt)}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>Updated {formatRelativeTime(selected.updatedAt || selected.lastActiveAt || selected.createdAt)}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Link
            to="/helpers"
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to helpers
          </Link>

          <Link
            to={`/helpers/${encodeURIComponent(selected.uid)}/messages`}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-teal-400/25 bg-teal-500/10 px-3.5 py-2 text-xs font-semibold text-teal-200 transition hover:bg-teal-500/20"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            WhatsApp messages
          </Link>

          {focusedServiceId ? (
            <Link
              to={`/services/${encodeURIComponent(focusedServiceId)}`}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10"
            >
              Open service
            </Link>
          ) : null}

          <button
            type="button"
            onClick={handleCopyUid}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-ink-800/80 px-3.5 py-2 font-mono text-xs text-slate-300 transition hover:border-white/20 hover:text-white"
            title={selected.uid}
          >
            {copiedId ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
            <span>{copiedId ? 'Copied UID' : `${selected.uid.slice(0, 12)}…`}</span>
          </button>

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
      <section aria-label="Helper performance and wallet metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Helper wallet</p>
          <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${walletBalance < 0 ? 'text-rose-400' : 'text-white'}`}>
            {formatCurrencyZar(walletBalance)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400">
            {walletSummary?.reconciliationBlocked ? 'Reconciliation hold active' : 'Wallet standing normal'}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Helper rating</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {ratingSummary?.overallCount ? `${ratingSummary.overallAverage.toFixed(1)} ★` : '—'}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
            {ratingSummary?.overallCount
              ? `${formatCount(ratingSummary.overallCount)} review${ratingSummary.overallCount === 1 ? '' : 's'}`
              : 'No ratings yet'}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Paid jobs & rewards</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {formatCount(rewardSummary?.eligibleCompletedPaidJobs || 0)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
            {formatCount(rewardSummary?.pointsBalance || 0)} pts
            {rewardSummary?.membershipLevel ? ` · ${rewardSummary.membershipLevel}` : ''}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
          <p className="text-xs font-medium text-slate-400">Service offerings</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">
            {formatCount(approvedCount)} / {formatCount(serviceRows.length)}
          </p>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
            {pendingCount > 0 ? (
              <span className="text-amber-400">{formatCount(pendingCount)} pending review</span>
            ) : (
              <span>Across {formatCount(serviceGroups.length)} service{serviceGroups.length === 1 ? '' : 's'}</span>
            )}
          </p>
        </div>
      </section>

      {/* Main Workspace Grid */}
      <section className="grid gap-6 xl:grid-cols-[0.95fr_1.35fr] xl:items-start">
        {/* Left Column: Profile, Moderation & Police Clearance */}
        <div className="space-y-6">
          <div className="divide-y divide-white/8 rounded-2xl border border-white/10 bg-ink-800/75">
            <div className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white">Profile, WhatsApp & contact</h2>
                <Link
                  to={`/helpers/${encodeURIComponent(selected.uid)}/messages`}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-300 hover:underline"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  View messages
                </Link>
              </div>
              <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-slate-400">WhatsApp link status</dt>
                  <dd className={`mt-1 text-sm font-medium ${hasLinkedWhatsApp ? 'text-emerald-400' : 'text-slate-400'}`}>
                    {hasLinkedWhatsApp
                      ? `Linked${selected.whatsappVerified ? ' & verified' : ''}`
                      : 'Not linked'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Linked WhatsApp number</dt>
                  <dd className="mt-1 font-mono text-sm text-white tabular-nums">
                    {selected.whatsappPhoneNumber || 'Not linked'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Email</dt>
                  <dd className="mt-1 break-all text-sm text-white">{selected.email || 'Not set'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">App phone number</dt>
                  <dd className="mt-1 font-mono text-sm text-white tabular-nums">{selected.phoneNumber || 'Not set'}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-400">Address & city</dt>
                  <dd className="mt-1 text-sm text-white">
                    {[selected.homeAddress || selected.customerProfile?.serviceAddress, selected.city].filter(Boolean).join(' · ') || 'Not set'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Provider type</dt>
                  <dd className="mt-1 text-sm capitalize text-white">{selected.providerType || 'Individual'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Business name</dt>
                  <dd className="mt-1 text-sm text-white">{selected.businessName || 'Not a business profile'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Agreement</dt>
                  <dd className={`mt-1 text-sm font-medium ${agreementMeta.textClass}`}>{agreementMeta.label}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-400">Location sharing</dt>
                  <dd className="mt-1 text-sm text-white">
                    {selected.locationSharingEnabled === false ? 'Disabled' : 'Enabled'}
                  </dd>
                </div>
                {selected.whatsappIdentityId ? (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-slate-400">WhatsApp identity ID</dt>
                    <dd className="mt-1 break-all font-mono text-xs text-slate-300">{selected.whatsappIdentityId}</dd>
                  </div>
                ) : null}
              </dl>
            </div>

            <div className="p-6">
              <h2 className="text-sm font-semibold text-white">Account moderation</h2>
              <p className="mt-1 text-xs text-slate-400">
                Approve helper verification, flag for review, or suspend dispatch access without erasing history.
              </p>

              {(accountMeta.suspended || accountMeta.frozen) ? (
                <div className={`mt-4 rounded-xl border p-3.5 text-xs ${accountMeta.suspended ? 'border-rose-400/35 bg-rose-500/10 text-rose-100' : 'border-amber-400/35 bg-amber-500/10 text-amber-100'}`}>
                  <p className="font-semibold">
                    {accountMeta.suspended ? 'Helper account is suspended' : 'Helper account is on temporary safety freeze'}
                  </p>
                  <p className="mt-1 opacity-90">
                    Reason: {String(selected.suspensionReason || selected.freezeReason || 'Safety / moderation review').replaceAll('_', ' ')}
                    {selected.suspensionCaseId || selected.freezeCaseId ? ` · Case ${selected.suspensionCaseId || selected.freezeCaseId}` : ''}
                  </p>
                  {selected.suspensionNotes ? (
                    <p className="mt-1 opacity-90">Admin note: {selected.suspensionNotes}</p>
                  ) : null}
                </div>
              ) : null}

              <label className="mt-4 block text-xs text-slate-300">
                Suspension reason / note (optional — shown to helper if suspended)
                <input
                  value={manualSuspensionNotes}
                  onChange={(event) => setManualSuspensionNotes(event.target.value)}
                  placeholder="e.g. Policy violation or conduct review"
                  disabled={isMutating}
                  className="mt-1.5 min-h-[38px] w-full rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs text-white outline-none placeholder:text-slate-500 focus:border-brand disabled:opacity-60"
                />
              </label>

              <div className="mt-4 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => applyProviderPatch({
                    verificationStatus: 'verified',
                    suspended: false,
                    blocked: false,
                    adminStatus: 'active',
                    matchingFrozen: false,
                    dispatchPaused: false,
                    bookingFrozen: false,
                    suspensionReason: null,
                    suspensionCaseId: null,
                    suspendedAtMs: null,
                    suspensionNotes: null,
                    freezeCaseId: null,
                    freezeTicketId: null,
                    freezeReason: null,
                  })}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-dark disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Verify
                </button>
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => applyProviderPatch({ verificationStatus: 'rejected', suspended: false, adminStatus: 'review' })}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-amber-400/25 bg-amber-500/10 px-4 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
                >
                  <ShieldAlert className="h-4 w-4" />
                  Mark review
                </button>
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={async () => {
                    const trimmedNotes = manualSuspensionNotes.trim();
                    await applyProviderPatch({
                      suspended: true,
                      blocked: true,
                      adminStatus: 'suspended',
                      onlineStatus: 'offline',
                      locationSharingEnabled: false,
                      matchingFrozen: true,
                      dispatchPaused: true,
                      suspendedAtMs: Date.now(),
                      suspensionReason: 'admin_manual_suspension',
                      suspensionNotes: trimmedNotes || null,
                    });
                    setManualSuspensionNotes('');
                  }}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-rose-400/25 bg-rose-500/10 px-4 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-60"
                >
                  <ShieldAlert className="h-4 w-4" />
                  Suspend
                </button>
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => applyProviderPatch({
                    suspended: false,
                    blocked: false,
                    adminStatus: 'active',
                    matchingFrozen: false,
                    dispatchPaused: false,
                    bookingFrozen: false,
                    suspensionReason: null,
                    suspensionCaseId: null,
                    suspendedAtMs: null,
                    suspensionNotes: null,
                    freezeCaseId: null,
                    freezeTicketId: null,
                    freezeReason: null,
                  })}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/10 disabled:opacity-60"
                >
                  <Check className="h-4 w-4" />
                  Restore
                </button>
              </div>
            </div>

            <div className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white">Tester mode</h2>
                <span className={`text-xs font-semibold ${selected.isTester ? 'text-amber-300' : 'text-slate-400'}`}>
                  {selected.isTester ? 'Tester mode active' : 'Standard helper'}
                </span>
              </div>
              <p className="mt-1 text-xs leading-5 text-slate-400">
                Allow this helper to match service requests at any distance and receive the 6-digit arrival PIN directly on WhatsApp and Helpers Web when testing. Turn off to restore normal 70 km limits.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => applyProviderPatch({ isTester: !selected.isTester })}
                  className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-60 ${
                    selected.isTester
                      ? 'border border-amber-400/30 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'border border-white/10 bg-white/5 text-white hover:bg-white/10'
                  }`}
                >
                  <FlaskConical className="h-4 w-4" />
                  {selected.isTester ? 'Disable tester mode' : 'Enable tester mode'}
                </button>
              </div>
            </div>
          </div>

          {/* Police Clearance Panel */}
          <div className="divide-y divide-white/8 rounded-2xl border border-white/10 bg-ink-800/75">
            <div className="flex items-start justify-between gap-3 p-6">
              <div>
                <h2 className="text-sm font-semibold text-white">Police clearance</h2>
                <p className={`mt-1 text-sm font-medium ${clearanceMeta.textClass}`}>
                  {isClearanceLoading ? 'Loading review status…' : clearanceDisplayLabel}
                </p>
                {clearanceReview?.submission?.uploadedAtMs ? (
                  <p className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
                    Uploaded {formatDateTime(clearanceReview.submission.uploadedAtMs)}
                    {clearanceReview.submission.size
                      ? ` · ${(clearanceReview.submission.size / (1024 * 1024)).toFixed(2)} MB`
                      : ''}
                  </p>
                ) : null}
              </div>

              <button
                type="button"
                aria-label="Refresh police-clearance status"
                title="Refresh police-clearance status"
                disabled={isClearanceLoading}
                onClick={() => refreshClearanceReview(selected.uid)}
                className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 p-2 text-slate-200 transition hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${isClearanceLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="space-y-4 p-6">
              {clearanceError ? <p className="text-xs text-rose-300">{clearanceError}</p> : null}
              {clearanceReview?.submission?.reviewReason ? (
                <p className="text-xs text-slate-300">
                  <span className="text-slate-400">Review note: </span>
                  {clearanceReview.submission.reviewReason}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={isMutating || isClearanceLoading || !clearanceReview?.submission?.canView}
                  onClick={() => openPoliceClearanceSubmission(clearanceReview?.submission?.id || '')}
                  className="inline-flex min-h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
                >
                  Open document
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
                {clearanceReview?.status === 'pending' ? (
                  <>
                    <button
                      type="button"
                      disabled={isMutating || isClearanceLoading}
                      onClick={() => applyPoliceClearanceReview('approved')}
                      className="inline-flex min-h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-brand px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-brand-dark disabled:opacity-50"
                    >
                      Approve clearance
                    </button>
                    <button
                      type="button"
                      disabled={isMutating || isClearanceLoading}
                      onClick={() => setReplacementReasonOpen((open) => !open)}
                      className="inline-flex min-h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      Request replacement
                    </button>
                  </>
                ) : null}
              </div>

              {replacementReasonOpen ? (
                <div className="space-y-2.5 border-t border-white/10 pt-4">
                  <label className="block text-xs text-slate-300">
                    Reason for requesting a replacement document (optional)
                    <input
                      value={replacementReason}
                      onChange={(event) => setReplacementReason(event.target.value)}
                      placeholder="e.g. Document expired or image unclear"
                      className="mt-1.5 min-h-[38px] w-full rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs text-white outline-none placeholder:text-slate-500 focus:border-brand"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={() => applyPoliceClearanceReview('resubmission_required', replacementReason)}
                      className="inline-flex min-h-[36px] items-center rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                    >
                      Send replacement request
                    </button>
                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={() => { setReplacementReasonOpen(false); setReplacementReason(''); }}
                      className="inline-flex min-h-[36px] items-center rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              {Array.isArray(clearanceReview?.submissions) && clearanceReview.submissions.length > 0 ? (
                <div className="border-t border-white/10 pt-4">
                  <p className="text-xs font-semibold text-slate-300">Submission archive</p>
                  <div className="mt-2 divide-y divide-white/8">
                    {clearanceReview.submissions.map((submission) => (
                      <div key={submission.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                        <div>
                          <p className="text-xs font-medium capitalize text-white">
                            {String(submission.status || 'submitted').replaceAll('_', ' ')}
                          </p>
                          <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {submission.uploadedAtMs ? formatDateTime(submission.uploadedAtMs) : 'Date unavailable'}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!submission.canView || Boolean(openingClearanceSubmissionId)}
                          onClick={() => openPoliceClearanceSubmission(submission.id)}
                          className="inline-flex min-h-[34px] shrink-0 items-center rounded-lg border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-white transition hover:bg-white/10 disabled:opacity-50"
                        >
                          {openingClearanceSubmissionId === submission.id ? 'Opening…' : 'Open file'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <p className="text-[11px] leading-5 text-slate-400">
                Document access uses a short-lived private link. Clearance status is tracked independently from general helper verification and offering approvals.
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Service Submissions & Work Photos */}
        <div className="rounded-2xl border border-white/10 bg-ink-800/75 p-6">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
            <div>
              <h2 className="text-sm font-semibold text-white">Service submissions & work photos</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Expand any offering below to inspect work photos and approve, pause, decline, or remove submissions.
              </p>
            </div>
            <div className="font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
              {formatCount(serviceGroups.length)} service{serviceGroups.length === 1 ? '' : 's'} · {formatCount(serviceRows.length)} offering{serviceRows.length === 1 ? '' : 's'}
            </div>
          </div>

          {serviceGroups.length ? (
            <div className="mt-4 space-y-5">
              {serviceGroups.map((group) => (
                <div key={group.serviceId} className="overflow-hidden rounded-xl border border-white/10 bg-ink-900/45">
                  <div className="flex flex-col gap-3 border-b border-white/10 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <h3 className="text-sm font-semibold text-white">{group.serviceName}</h3>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className={`text-xs font-medium tabular-nums ${group.pendingCount ? 'text-amber-400' : 'text-emerald-400'}`}>
                          {formatCount(group.pendingCount)} pending
                        </span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="font-mono text-xs text-slate-400 tabular-nums">
                          {formatCount(group.totalCount)} offering{group.totalCount === 1 ? '' : 's'}
                        </span>
                      </div>
                      {group.serviceDescription ? (
                        <p className="mt-0.5 truncate text-xs text-slate-400">{group.serviceDescription}</p>
                      ) : null}
                    </div>

                    {group.rows.length > 0 && group.approvedActiveCount < group.rows.length ? (
                      <button
                        type="button"
                        disabled={isMutating}
                        onClick={() => applyBulkServiceApprove(group)}
                        className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-dark disabled:opacity-60"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve all options
                      </button>
                    ) : null}
                  </div>

                  <div className="divide-y divide-white/8">
                    {group.rows.map((row, index) => {
                      const defaultOpen = (focusedServiceId === group.serviceId && index === 0) || group.rows.length === 1;
                      const optionHeading = row.optionTitle
                        || (row.optionId ? row.optionId : `${row.serviceName} · All options`);
                      const optionSubtitle = row.optionId ? 'Option submission' : 'Service-level submission';

                      return (
                        <details key={row.offeringId} open={defaultOpen} className="group">
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 transition hover:bg-white/[0.03] [&::-webkit-details-marker]:hidden">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-white">{optionHeading}</p>
                              <p className="mt-0.5 text-xs text-slate-400">
                                {optionSubtitle}
                                <span aria-hidden="true"> · </span>
                                <span className="font-mono tabular-nums">
                                  {formatCount((row.pictures || []).length)} photo{(row.pictures || []).length === 1 ? '' : 's'}
                                </span>
                              </p>
                            </div>

                            <div className="flex items-center gap-3 shrink-0 text-xs whitespace-nowrap">
                              {row.approvalSource === 'verification_job' ? (
                                <>
                                  <span className="rounded-md border border-teal-400/30 bg-teal-500/10 px-2 py-0.5 text-[11px] font-medium text-teal-200">
                                    Verified via job
                                  </span>
                                  <span aria-hidden="true" className="text-slate-600">·</span>
                                </>
                              ) : null}
                              <span className={`font-medium ${offeringStatusClass(row.offeringStatus)}`}>
                                {offeringStatusLabel(row.offeringStatus)}
                              </span>
                              <span aria-hidden="true" className="text-slate-600">·</span>
                              <span className={row.offeringActive ? 'text-emerald-400' : 'text-slate-400'}>
                                {row.offeringActive ? 'Active' : 'Paused'}
                              </span>
                              <ChevronDown className="h-4 w-4 text-slate-400 transition group-open:rotate-180" />
                            </div>
                          </summary>

                          <div className="border-t border-white/8 bg-ink-900/35 px-4 pb-4 pt-4">
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                              {(row.pictures || []).length ? row.pictures.map((picture) => (
                                <OfferingWorkPhoto
                                  key={picture.id}
                                  picture={picture}
                                  serviceName={row.serviceName}
                                />
                              )) : (
                                <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] p-4 text-xs text-slate-400 sm:col-span-2 lg:col-span-3">
                                  No work photos uploaded for this offering.
                                </div>
                              )}
                            </div>

                            <div className="mt-4 flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={isMutating}
                                onClick={() => applyServiceOfferingPatch(row, { status: 'approved', active: true, verified: true })}
                                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-dark disabled:opacity-60"
                              >
                                <Check className="h-3.5 w-3.5" />
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={isMutating}
                                onClick={() => applyServiceOfferingPatch(row, { status: 'pending', active: false })}
                                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-400/25 bg-amber-500/10 px-3.5 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
                              >
                                <Pause className="h-3.5 w-3.5" />
                                Pause
                              </button>
                              <button
                                type="button"
                                disabled={isMutating}
                                onClick={() => applyServiceOfferingPatch(row, { status: 'rejected', active: false, verified: false })}
                                className="inline-flex min-h-[36px] shrink-0 items-center whitespace-nowrap rounded-lg border border-rose-400/25 bg-rose-500/10 px-3.5 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-60"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                disabled={isMutating}
                                onClick={() => setPendingRemovalRow(row)}
                                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-60"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Remove
                              </button>
                            </div>
                          </div>
                        </details>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-4 rounded-xl border border-dashed border-white/15 bg-ink-900/40 px-6 py-10 text-center">
              <p className="text-sm font-semibold text-white">No service submissions yet</p>
              <p className="mt-1 text-xs text-slate-400">
                This helper has not uploaded any service offerings or work photos yet.
              </p>
            </div>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(pendingRemovalRow)}
        title="Remove helper service offering?"
        description={pendingRemovalRow ? `This removes ${pendingRemovalRow.serviceName}${pendingRemovalRow.optionTitle ? ` — ${pendingRemovalRow.optionTitle}` : ''} from ${displayName}.` : ''}
        confirmLabel="Remove offering"
        tone="danger"
        isBusy={isMutating}
        errorMessage={actionError}
        onConfirm={confirmRemoveServiceOffering}
        onCancel={() => setPendingRemovalRow(null)}
      />
    </div>
  );
}
