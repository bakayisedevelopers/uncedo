import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, RefreshCw, Search } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  flattenProviderServices,
  listHelperProfiles,
  listHelperWalletSummaries,
  listRatingAccountSummaries,
  listRewardAccountSummaries,
} from '../services/adminService';
import {
  formatCount,
  formatCurrencyZar,
  formatRelativeTime,
  resolveHelperAccountMeta,
  resolveHelperAgreementMeta,
  resolveHelperClearanceMeta,
  toTimestampMs,
} from '../utils/adminFormat';
import { isPendingServiceOfferingStatus } from '../utils/moderationView';

const QUEUE_TABS = [
  { id: 'all', label: 'All' },
  { id: 'needs_action', label: 'Needs action' },
  { id: 'clearance', label: 'Clearances' },
  { id: 'pending_offerings', label: 'Pending offerings' },
  { id: 'verified', label: 'Verified' },
  { id: 'suspended', label: 'Suspended' },
];

function HelpersSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading helpers directory">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((slot) => (
          <div key={slot} className="h-[112px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        ))}
      </div>
      <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
    </div>
  );
}

export default function HelpersPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFilter = QUEUE_TABS.some((tab) => tab.id === searchParams.get('filter'))
    ? searchParams.get('filter')
    : 'all';

  const [helpers, setHelpers] = useState([]);
  const [walletMap, setWalletMap] = useState(() => new Map());
  const [ratingMap, setRatingMap] = useState(() => new Map());
  const [rewardMap, setRewardMap] = useState(() => new Map());
  const [search, setSearch] = useState('');
  const [queueFilter, setQueueFilter] = useState(initialFilter);
  const [providerTypeFilter, setProviderTypeFilter] = useState('all');
  const [sortBy, setSortBy] = useState('priority');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const handleFilterChange = (nextFilter) => {
    setQueueFilter(nextFilter);
    const nextParams = new URLSearchParams(searchParams);
    if (nextFilter === 'all') nextParams.delete('filter');
    else nextParams.set('filter', nextFilter);
    setSearchParams(nextParams, { replace: true });
  };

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
        throw helpersRes.reason || new Error('Unable to refresh helper profiles.');
      }

      setHelpers(helpersRes.value || []);
      setWalletMap(walletRes.status === 'fulfilled' ? walletRes.value : new Map());
      setRatingMap(ratingRes.status === 'fulfilled' ? ratingRes.value : new Map());
      setRewardMap(rewardRes.status === 'fulfilled' ? rewardRes.value : new Map());
    } catch (error) {
      setLoadError(error?.message || 'Unable to refresh helper profiles.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const enrichedHelpers = useMemo(() => helpers.map((profile) => {
    const serviceRows = flattenProviderServices([profile]);
    const pendingCount = serviceRows.filter((row) => isPendingServiceOfferingStatus(row.offeringStatus)).length;
    const approvedCount = serviceRows.filter((row) => row.offeringStatus === 'approved' && row.offeringActive !== false).length;
    const photoCount = serviceRows.reduce((sum, row) => sum + (Array.isArray(row.photos) ? row.photos.length : 0), 0);
    const serviceNames = [...new Set(serviceRows.map((row) => row.serviceName).filter(Boolean))];

    const accountMeta = resolveHelperAccountMeta(profile);
    const clearance = resolveHelperClearanceMeta(profile);
    const agreement = resolveHelperAgreementMeta(profile);
    const wallet = walletMap.get(profile.uid) || {
      balance: Number(profile.wallet?.balance || 0) || 0,
      reconciliationBlocked: false,
    };
    const rating = ratingMap.get(profile.uid) || { overallAverage: 0, overallCount: 0 };
    const reward = rewardMap.get(profile.uid) || { eligibleCompletedPaidJobs: 0, membershipLevel: '' };
    const isOnline = String(profile.onlineStatus || '').toLowerCase() === 'online';
    const needsAction = clearance.pending || pendingCount > 0 || (!accountMeta.verified && !accountMeta.suspended);

    return {
      profile,
      serviceRows,
      serviceNames,
      pendingCount,
      approvedCount,
      photoCount,
      accountMeta,
      clearance,
      agreement,
      wallet,
      rating,
      reward,
      isOnline,
      needsAction,
      displayName: profile.fullName || profile.displayName || profile.email || profile.uid,
      updatedAtMs: toTimestampMs(profile.updatedAt || profile.lastActiveAt || profile.createdAt),
    };
  }), [helpers, ratingMap, rewardMap, walletMap]);

  const summary = useMemo(() => {
    const verifiedCount = enrichedHelpers.filter((item) => item.accountMeta.verified).length;
    const onlineCount = enrichedHelpers.filter((item) => item.isOnline).length;
    const totalOfferings = enrichedHelpers.reduce((sum, item) => sum + item.serviceRows.length, 0);
    const approvedOfferings = enrichedHelpers.reduce((sum, item) => sum + item.approvedCount, 0);
    const totalPendingOfferings = enrichedHelpers.reduce((sum, item) => sum + item.pendingCount, 0);
    const helpersWithPending = enrichedHelpers.filter((item) => item.pendingCount > 0).length;
    const pendingClearances = enrichedHelpers.filter((item) => item.clearance.pending).length;
    const agreementOutdated = enrichedHelpers.filter((item) => !item.agreement.current).length;

    return {
      verifiedCount,
      onlineCount,
      totalOfferings,
      approvedOfferings,
      totalPendingOfferings,
      helpersWithPending,
      pendingClearances,
      agreementOutdated,
    };
  }, [enrichedHelpers]);

  const filteredHelpers = useMemo(() => {
    const normalizedSearch = String(search || '').trim().toLowerCase();

    return enrichedHelpers
      .filter((item) => {
        if (queueFilter === 'needs_action' && !item.needsAction) return false;
        if (queueFilter === 'clearance' && !item.clearance.pending) return false;
        if (queueFilter === 'pending_offerings' && item.pendingCount === 0) return false;
        if (queueFilter === 'verified' && !item.accountMeta.verified) return false;
        if (queueFilter === 'suspended' && !item.accountMeta.suspended) return false;

        if (providerTypeFilter !== 'all') {
          const pType = String(item.profile.providerType || 'individual').toLowerCase();
          if (providerTypeFilter === 'business' && pType !== 'business') return false;
          if (providerTypeFilter === 'individual' && pType === 'business') return false;
        }

        if (!normalizedSearch) return true;
        return [
          item.profile.uid,
          item.displayName,
          item.profile.email,
          item.profile.phoneNumber,
          item.profile.businessName,
          item.profile.city,
          item.serviceNames.join(' '),
        ].some((value) => String(value || '').toLowerCase().includes(normalizedSearch));
      })
      .sort((left, right) => {
        if (sortBy === 'name') {
          return left.displayName.localeCompare(right.displayName);
        }
        if (sortBy === 'offerings') {
          if (right.serviceRows.length !== left.serviceRows.length) {
            return right.serviceRows.length - left.serviceRows.length;
          }
        }
        if (sortBy === 'wallet') {
          if (right.wallet.balance !== left.wallet.balance) {
            return right.wallet.balance - left.wallet.balance;
          }
        }
        if (sortBy === 'rating') {
          if (right.rating.overallAverage !== left.rating.overallAverage) {
            return right.rating.overallAverage - left.rating.overallAverage;
          }
        }
        if (right.clearance.pending !== left.clearance.pending) {
          return Number(right.clearance.pending) - Number(left.clearance.pending);
        }
        if (right.pendingCount !== left.pendingCount) {
          return right.pendingCount - left.pendingCount;
        }
        return left.displayName.localeCompare(right.displayName);
      });
  }, [enrichedHelpers, providerTypeFilter, queueFilter, search, sortBy]);

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-teal-300">Helpers & providers</p>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Helper directory, compliance & offering moderation
          </h1>
          <p className="text-sm leading-6 text-slate-300">
            Track helper verification, police clearance reviews, legal agreement versions, wallet standing, ratings, and submitted service offerings.
          </p>
        </div>

        <button
          type="button"
          onClick={load}
          disabled={isLoading}
          aria-label="Refresh helpers and clearance statuses"
          className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </section>

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={load}
            className="rounded-lg border border-rose-400/30 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500/20"
          >
            Retry
          </button>
        </div>
      ) : null}

      {isLoading ? (
        <HelpersSkeleton />
      ) : (
        <>
          {/* 4-Metric KPI Strip */}
          <section aria-label="Helper summary metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Helpers onboarded</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">{formatCount(helpers.length)}</p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                <span className="text-emerald-400">{formatCount(summary.verifiedCount)} verified</span>
                <span aria-hidden="true"> · </span>
                <span>{formatCount(summary.onlineCount)} online now</span>
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Service offerings</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">{formatCount(summary.totalOfferings)}</p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                <span className="text-emerald-400">{formatCount(summary.approvedOfferings)} active & approved</span>
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Pending offerings</p>
              <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${summary.totalPendingOfferings ? 'text-amber-400' : 'text-white'}`}>
                {formatCount(summary.totalPendingOfferings)}
              </p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                Across {formatCount(summary.helpersWithPending)} helper{summary.helpersWithPending === 1 ? '' : 's'}
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Compliance queue</p>
              <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${summary.pendingClearances ? 'text-amber-400' : 'text-white'}`}>
                {formatCount(summary.pendingClearances)}
              </p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                Clearances waiting · {formatCount(summary.agreementOutdated)} agreement pending
              </p>
            </div>
          </section>

          {/* Search, Segmented Queue Filter & Type/Sort Bar */}
          <section className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-ink-800/75 p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <label className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name, email, phone, business, city, or service"
                  className="min-h-[40px] w-full rounded-xl border border-white/10 bg-ink-900/80 py-2 pl-10 pr-4 text-sm text-white outline-none placeholder:text-slate-500 focus:border-brand"
                />
              </label>

              <div className="flex flex-wrap items-center gap-3">
                <span className="font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                  {formatCount(filteredHelpers.length)} helpers shown
                </span>
                <select
                  aria-label="Filter by provider type"
                  value={providerTypeFilter}
                  onChange={(event) => setProviderTypeFilter(event.target.value)}
                  className="min-h-[40px] rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs font-medium text-white outline-none focus:border-brand"
                >
                  <option value="all">All types</option>
                  <option value="individual">Individual</option>
                  <option value="business">Business</option>
                </select>
                <select
                  aria-label="Sort helpers"
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value)}
                  className="min-h-[40px] rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs font-medium text-white outline-none focus:border-brand"
                >
                  <option value="priority">Sort: Moderation priority</option>
                  <option value="offerings">Sort: Most offerings</option>
                  <option value="wallet">Sort: Wallet balance</option>
                  <option value="rating">Sort: Highest rated</option>
                  <option value="name">Sort: Name (A–Z)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 self-start rounded-xl border border-white/10 bg-ink-900/80 p-1">
              {QUEUE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleFilterChange(tab.id)}
                  className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    queueFilter === tab.id
                      ? 'bg-white/15 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </section>

          {!filteredHelpers.length ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
              <p className="text-base font-semibold text-white">No helpers match your current filter</p>
              <p className="mt-1 text-sm text-slate-400">
                Reset the search or queue filter to view all onboarded helpers.
              </p>
              {(search || queueFilter !== 'all' || providerTypeFilter !== 'all') ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setProviderTypeFilter('all');
                    handleFilterChange('all');
                  }}
                  className="mt-4 inline-flex min-h-[40px] items-center rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
                >
                  Reset filters
                </button>
              ) : null}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/75">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-left text-xs">
                  <thead className="border-b border-white/10 bg-ink-900/50 text-slate-400">
                    <tr>
                      <th className="px-5 py-3.5 font-medium">Helper & contact</th>
                      <th className="px-4 py-3.5 font-medium">Verification & status</th>
                      <th className="px-4 py-3.5 font-medium">Clearance & agreement</th>
                      <th className="px-4 py-3.5 font-medium">Offerings & services</th>
                      <th className="px-4 py-3.5 text-right font-medium">Wallet & rating</th>
                      <th className="px-5 py-3.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {filteredHelpers.map((item) => {
                      const { profile } = item;
                      const servicePreview = item.serviceNames.slice(0, 2).join(', ');
                      const extraServices = item.serviceNames.length > 2 ? ` +${item.serviceNames.length - 2}` : '';

                      return (
                        <tr
                          key={profile.uid}
                          onClick={() => navigate(`/helpers/${profile.uid}`)}
                          className="cursor-pointer transition hover:bg-white/[0.03]"
                        >
                          <td className="px-5 py-4 align-top">
                            <p className="text-sm font-semibold text-white">{item.displayName}</p>
                            <p className="mt-0.5 text-slate-300">
                              {profile.businessName || (profile.providerType === 'business' ? 'Business helper' : 'Individual')}
                              {profile.city ? ` · ${profile.city}` : ''}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                              {profile.email || 'No email'}
                              {profile.phoneNumber ? ` · ${profile.phoneNumber}` : ''}
                            </p>
                          </td>

                          <td className="px-4 py-4 align-top whitespace-nowrap">
                            <p className={`font-semibold ${item.accountMeta.textClass}`}>
                              {item.accountMeta.label}
                            </p>
                            <p className={`mt-1 ${item.isOnline ? 'text-emerald-400' : 'text-slate-400'}`}>
                              {item.isOnline ? 'Online' : 'Offline'}
                              {profile.locationSharingEnabled === false ? ' · Location off' : ''}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              Updated {formatRelativeTime(item.updatedAtMs)}
                            </p>
                          </td>

                          <td className="px-4 py-4 align-top whitespace-nowrap">
                            <p className={`font-medium ${item.clearance.textClass}`}>
                              Clearance: {item.clearance.label}
                            </p>
                            <p className={`mt-1 ${item.agreement.textClass}`}>
                              Agreement: {item.agreement.label}
                            </p>
                          </td>

                          <td className="px-4 py-4 align-top">
                            <p className="font-mono text-white tabular-nums">
                              <span>{formatCount(item.approvedCount)} approved</span>
                              <span className="text-slate-500"> / {formatCount(item.serviceRows.length)} total</span>
                              {item.pendingCount > 0 ? (
                                <span className="text-amber-400"> · {formatCount(item.pendingCount)} pending</span>
                              ) : null}
                            </p>
                            <p className="mt-1 max-w-[260px] truncate text-slate-300">
                              {servicePreview ? `${servicePreview}${extraServices}` : 'No services added yet'}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              {formatCount(item.photoCount)} work photo{item.photoCount === 1 ? '' : 's'}
                            </p>
                          </td>

                          <td className="px-4 py-4 text-right align-top whitespace-nowrap font-mono tabular-nums">
                            <p className={`text-sm font-semibold ${item.wallet.balance < 0 ? 'text-rose-400' : 'text-white'}`}>
                              {formatCurrencyZar(item.wallet.balance)}
                            </p>
                            <p className="mt-1 text-slate-300">
                              {item.rating.overallCount > 0
                                ? `${item.rating.overallAverage.toFixed(1)} ★ (${formatCount(item.rating.overallCount)})`
                                : 'No ratings'}
                            </p>
                            <p className="mt-1 text-[11px] text-slate-500">
                              {formatCount(item.reward.eligibleCompletedPaidJobs)} paid job{item.reward.eligibleCompletedPaidJobs === 1 ? '' : 's'}
                              {item.wallet.reconciliationBlocked ? ' · Reconciliation hold' : ''}
                            </p>
                          </td>

                          <td className="px-5 py-4 text-right align-top whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                navigate(`/helpers/${profile.uid}`);
                              }}
                              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:border-brand/40 hover:bg-brand/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                            >
                              Inspect
                              <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
