import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, MapPin, RefreshCw, Search, UserCheck } from 'lucide-react';
import {
  listCustomerProfiles,
  listRatingAccountSummaries,
  listRecentServiceRequests,
  listRewardAccountSummaries,
} from '../services/adminService';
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
  toTimestampMs,
} from '../utils/adminFormat';

const FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'personal', label: 'Personal' },
  { id: 'business', label: 'Business' },
  { id: 'bookings', label: 'With bookings' },
  { id: 'suspended', label: 'Suspended' },
];

function isBusinessCustomer(profile = {}) {
  return (
    String(profile.customerProfile?.customerType || '').trim().toLowerCase() === 'business'
    || Boolean(profile.customerProfile?.businessName)
  );
}

function CustomersSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading customers directory">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((slot) => (
          <div key={slot} className="h-[112px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[400px_1fr]">
        <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      </div>
    </div>
  );
}

export default function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [requests, setRequests] = useState([]);
  const [rewardMap, setRewardMap] = useState(() => new Map());
  const [ratingMap, setRatingMap] = useState(() => new Map());
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState('all');
  const [sortBy, setSortBy] = useState('updated');
  const [copiedUid, setCopiedUid] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const [customerRes, requestsRes, rewardRes, ratingRes] = await Promise.allSettled([
        listCustomerProfiles(),
        listRecentServiceRequests(200),
        listRewardAccountSummaries(),
        listRatingAccountSummaries(),
      ]);

      if (customerRes.status === 'rejected') {
        throw customerRes.reason || new Error('Unable to load customer profiles.');
      }

      const items = customerRes.value || [];
      setCustomers(items);
      setRequests(requestsRes.status === 'fulfilled' ? requestsRes.value : []);
      setRewardMap(rewardRes.status === 'fulfilled' ? rewardRes.value : new Map());
      setRatingMap(ratingRes.status === 'fulfilled' ? ratingRes.value : new Map());
      setSelectedId((current) => (current && items.some((item) => item.uid === current) ? current : items[0]?.uid || ''));
    } catch (error) {
      setLoadError(error?.message || 'Unable to load customers.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const requestsByCustomerId = useMemo(() => {
    const grouped = new Map();
    requests.forEach((req) => {
      if (!req.customerId) return;
      if (!grouped.has(req.customerId)) grouped.set(req.customerId, []);
      grouped.get(req.customerId).push(req);
    });
    return grouped;
  }, [requests]);

  const summary = useMemo(() => {
    let businessCount = 0;
    let addressCount = 0;
    let totalWallet = 0;
    let suspendedCount = 0;

    customers.forEach((item) => {
      if (isBusinessCustomer(item)) businessCount += 1;
      if (customerPrimaryAddress(item)) addressCount += 1;
      if (item.suspended || item.adminStatus === 'suspended') suspendedCount += 1;
      totalWallet += Number(item.wallet?.balance || 0) || 0;
    });

    const customersWithBookings = customers.filter((item) => (requestsByCustomerId.get(item.uid)?.length || 0) > 0).length;
    const totalBookingValue = requests.reduce((sum, req) => sum + (Number(req.totalAmount || 0) || 0), 0);

    return {
      businessCount,
      personalCount: Math.max(0, customers.length - businessCount),
      addressCount,
      totalWallet,
      suspendedCount,
      customersWithBookings,
      totalBookingValue,
    };
  }, [customers, requests, requestsByCustomerId]);

  const filtered = useMemo(() => {
    const normalizedSearch = String(search || '').trim().toLowerCase();

    const list = customers.filter((item) => {
      const customerRequests = requestsByCustomerId.get(item.uid) || [];
      const isBusiness = isBusinessCustomer(item);
      const isSuspended = Boolean(item.suspended || item.adminStatus === 'suspended');

      if (filterTab === 'personal' && isBusiness) return false;
      if (filterTab === 'business' && !isBusiness) return false;
      if (filterTab === 'bookings' && customerRequests.length === 0) return false;
      if (filterTab === 'suspended' && !isSuspended) return false;

      if (!normalizedSearch) return true;
      return [
        item.uid,
        item.fullName,
        item.displayName,
        item.email,
        item.phoneNumber,
        item.referralCode,
        item.customerProfile?.serviceAddress,
        item.customerProfile?.businessName,
        item.homeAddress,
        item.city,
      ].some((value) => String(value || '').toLowerCase().includes(normalizedSearch));
    });

    return list.sort((left, right) => {
      if (sortBy === 'name') {
        const a = left.fullName || left.displayName || left.email || left.uid;
        const b = right.fullName || right.displayName || right.email || right.uid;
        return a.localeCompare(b);
      }
      if (sortBy === 'wallet') {
        return (Number(right.wallet?.balance || 0) || 0) - (Number(left.wallet?.balance || 0) || 0);
      }
      if (sortBy === 'bookings') {
        const rightCount = requestsByCustomerId.get(right.uid)?.length || 0;
        const leftCount = requestsByCustomerId.get(left.uid)?.length || 0;
        if (rightCount !== leftCount) return rightCount - leftCount;
      }
      const rightMs = toTimestampMs(right.updatedAt || right.lastActiveAt || right.createdAt);
      const leftMs = toTimestampMs(left.updatedAt || left.lastActiveAt || left.createdAt);
      return rightMs - leftMs;
    });
  }, [customers, filterTab, requestsByCustomerId, search, sortBy]);

  const selected = filtered.find((item) => item.uid === selectedId) || filtered[0] || null;
  const selectedRequests = useMemo(
    () => (selected ? (requestsByCustomerId.get(selected.uid) || []) : []),
    [requestsByCustomerId, selected],
  );
  const selectedRewards = selected ? rewardMap.get(selected.uid) : null;
  const selectedRating = selected ? ratingMap.get(selected.uid) : null;

  const handleCopyUid = async (uid) => {
    if (!uid || !navigator?.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(uid);
      setCopiedUid(uid);
      window.setTimeout(() => setCopiedUid((prev) => (prev === uid ? '' : prev)), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-teal-300">Customer directory</p>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Customer profiles, addresses & booking activity
          </h1>
          <p className="text-sm leading-6 text-slate-300">
            Inspect contact details, saved service locations, wallet balances, reward standing, and recent requests per customer.
          </p>
        </div>

        <button
          type="button"
          onClick={load}
          disabled={isLoading}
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
        <CustomersSkeleton />
      ) : (
        <>
          {/* 4-Metric Summary Strip */}
          <section aria-label="Customer metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Registered customers</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">{formatCount(customers.length)}</p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {formatCount(summary.personalCount)} personal · {formatCount(summary.businessCount)} business
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Saved service addresses</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">{formatCount(summary.addressCount)}</p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {customers.length ? `${Math.round((summary.addressCount / customers.length) * 100)}% address coverage` : 'No records yet'}
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Total wallet credit</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">{formatCurrencyZar(summary.totalWallet)}</p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {formatCount(summary.suspendedCount)} suspended account{summary.suspendedCount === 1 ? '' : 's'}
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
              <p className="text-xs font-medium text-slate-400">Customers with recent requests</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-white tabular-nums">{formatCount(summary.customersWithBookings)}</p>
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {formatCount(requests.length)} requests · {formatCurrencyZar(summary.totalBookingValue)}
              </p>
            </div>
          </section>

          {/* Search, Segmented Tabs & Sort Controls */}
          <section className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-ink-800/75 p-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
              <label className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name, email, phone, address, city, or UID"
                  className="min-h-[40px] w-full rounded-xl border border-white/10 bg-ink-900/80 py-2 pl-10 pr-4 text-sm text-white outline-none placeholder:text-slate-500 focus:border-brand"
                />
              </label>

              <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-white/10 bg-ink-900/80 p-1">
                {FILTER_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className={`min-h-[32px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      filterTab === tab.id
                        ? 'bg-white/15 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                {formatCount(filtered.length)} shown
              </span>
              <select
                aria-label="Sort customers"
                value={sortBy}
                onChange={(event) => setSortBy(event.target.value)}
                className="min-h-[40px] rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs font-medium text-white outline-none focus:border-brand"
              >
                <option value="updated">Sort: Recently updated</option>
                <option value="bookings">Sort: Most bookings</option>
                <option value="wallet">Sort: Wallet balance</option>
                <option value="name">Sort: Name (A–Z)</option>
              </select>
            </div>
          </section>

          {!filtered.length ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
              <p className="text-base font-semibold text-white">No customers match this filter</p>
              <p className="mt-1 text-sm text-slate-400">
                Try clearing your search query or switching back to all customers.
              </p>
              {(search || filterTab !== 'all') ? (
                <button
                  type="button"
                  onClick={() => { setSearch(''); setFilterTab('all'); }}
                  className="mt-4 inline-flex min-h-[40px] items-center rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-[400px_1fr] lg:items-start">
              {/* Left Master List */}
              <div className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/75">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 text-xs font-medium text-slate-400">
                  <span>Customer</span>
                  <span>Wallet / Bookings</span>
                </div>
                <div className="max-h-[720px] divide-y divide-white/8 overflow-y-auto">
                  {filtered.map((customer) => {
                    const isSelected = customer.uid === selected?.uid;
                    const customerBookings = requestsByCustomerId.get(customer.uid)?.length || 0;
                    const walletBalance = Number(customer.wallet?.balance || 0) || 0;
                    const isSuspended = Boolean(customer.suspended || customer.adminStatus === 'suspended');
                    const address = customerPrimaryAddress(customer) || 'No address recorded';
                    const name = customer.fullName || customer.displayName || customer.email || customer.uid;

                    return (
                      <button
                        type="button"
                        key={customer.uid}
                        onClick={() => setSelectedId(customer.uid)}
                        className={`flex w-full items-start justify-between gap-3 px-4 py-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${
                          isSelected ? 'bg-brand/15' : 'hover:bg-white/[0.03]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-sm font-semibold text-white">{name}</p>
                            {isSuspended ? (
                              <span className="shrink-0 text-[11px] font-medium text-rose-400">Suspended</span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate text-xs text-slate-400">
                            {customer.email || customer.phoneNumber || customer.uid}
                          </p>
                          <p className="mt-1 truncate text-xs text-slate-500">
                            {isBusinessCustomer(customer) ? 'Business' : 'Personal'}
                            <span aria-hidden="true"> · </span>
                            {address}
                          </p>
                        </div>

                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <p className="text-xs font-medium text-white">{formatCurrencyZar(walletBalance)}</p>
                          <p className="mt-1 text-[11px] text-slate-400">
                            {formatCount(customerBookings)} req{customerBookings === 1 ? '' : 's'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right Detail Inspector (Single-Elevation, Hairline Divided) */}
              {selected ? (
                <div className="rounded-2xl border border-white/10 bg-ink-800/75">
                  {/* Profile Header */}
                  <div className="flex flex-col gap-4 border-b border-white/10 p-6 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                        <span className={selected.suspended || selected.adminStatus === 'suspended' ? 'font-medium text-rose-400' : 'font-medium text-emerald-400'}>
                          {selected.suspended || selected.adminStatus === 'suspended' ? 'Suspended' : 'Active account'}
                        </span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="text-slate-300">{isBusinessCustomer(selected) ? 'Business profile' : 'Personal profile'}</span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="text-slate-400">Roles: {(selected.roles?.length ? selected.roles : [selected.activeRole || 'customer']).join(', ')}</span>
                      </div>
                      <h2 className="truncate text-xl font-semibold text-white">
                        {selected.fullName || selected.displayName || selected.email || 'Unnamed customer'}
                      </h2>
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums">
                        <span>Joined {formatShortDate(selected.createdAt)}</span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span>Last updated {formatRelativeTime(selected.updatedAt || selected.lastActiveAt || selected.createdAt)}</span>
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleCopyUid(selected.uid)}
                      className="inline-flex min-h-[36px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-white/10 bg-ink-900/70 px-3 py-1.5 font-mono text-xs text-slate-300 transition hover:border-white/20 hover:text-white"
                      title={selected.uid}
                    >
                      {copiedUid === selected.uid ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
                      <span>{copiedUid === selected.uid ? 'Copied UID' : `${selected.uid.slice(0, 12)}…`}</span>
                    </button>
                  </div>

                  {/* Contact & Location Section */}
                  <div className="border-b border-white/10 p-6">
                    <h3 className="text-xs font-semibold text-slate-300">Contact & location</h3>
                    <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                      <div>
                        <dt className="text-xs text-slate-400">Email</dt>
                        <dd className="mt-1 break-all text-sm text-white">{selected.email || 'Not set'}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Phone number</dt>
                        <dd className="mt-1 font-mono text-sm text-white tabular-nums">{selected.phoneNumber || selected.whatsappPhone || 'Not set'}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Service address</dt>
                        <dd className="mt-1 text-sm text-white">{selected.customerProfile?.serviceAddress || 'Not set'}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Home address / city</dt>
                        <dd className="mt-1 text-sm text-white">
                          {[selected.homeAddress, selected.city].filter(Boolean).join(' · ') || 'Not set'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Saved coordinates</dt>
                        <dd className="mt-1 flex items-center gap-1.5 font-mono text-sm text-slate-200 tabular-nums">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span>{extractCoordinatesLabel(selected) || 'Not captured'}</span>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Discovery source</dt>
                        <dd className="mt-1 text-sm text-white">{selected.customerProfile?.discoverySource || 'Not recorded'}</dd>
                      </div>
                    </dl>
                  </div>

                  {/* Wallet, Rewards & Engagement Section */}
                  <div className="border-b border-white/10 p-6">
                    <h3 className="text-xs font-semibold text-slate-300">Wallet, rewards & rating</h3>
                    <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
                      <div>
                        <dt className="text-xs text-slate-400">Wallet balance</dt>
                        <dd className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
                          {formatCurrencyZar(selected.wallet?.balance || 0)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Reward points</dt>
                        <dd className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
                          {formatCount(selectedRewards?.pointsBalance ?? selected.rewards?.points ?? 0)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Membership tier</dt>
                        <dd className="mt-1 text-sm font-medium text-white">
                          {selectedRewards?.membershipLevel || 'Standard'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-400">Customer rating</dt>
                        <dd className="mt-1 font-mono text-sm text-white tabular-nums">
                          {selectedRating?.overallCount
                            ? `${selectedRating.overallAverage.toFixed(1)} (${formatCount(selectedRating.overallCount)} reviews)`
                            : 'No ratings yet'}
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-5 grid gap-x-6 gap-y-3 border-t border-white/8 pt-4 text-xs sm:grid-cols-2 xl:grid-cols-3">
                      <div>
                        <span className="text-slate-400">Account type: </span>
                        <span className="text-white">{selected.customerProfile?.accountType || 'Standard'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">Referral code: </span>
                        <span className="font-mono text-white">{selected.referralCode || selected.referralSlug || 'None'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">Free minutes remaining: </span>
                        <span className="font-mono text-white tabular-nums">{formatCount(selected.freeMinutesRemaining || 0)}</span>
                      </div>
                      {selected.customerProfile?.businessName ? (
                        <div className="sm:col-span-2 xl:col-span-3">
                          <span className="text-slate-400">Business details: </span>
                          <span className="text-white">
                            {[
                              selected.customerProfile.businessName,
                              selected.customerProfile.businessCategory,
                              selected.customerProfile.businessEmail,
                            ].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      ) : null}
                      {selected.customerProfile?.preferredServiceCategories?.length ? (
                        <div className="sm:col-span-2 xl:col-span-3">
                          <span className="text-slate-400">Preferred categories: </span>
                          <span className="text-white">
                            {selected.customerProfile.preferredServiceCategories.join(', ')}
                          </span>
                        </div>
                      ) : null}
                      {(selected.studentProfile?.grade || selected.studentProfile?.curriculum) ? (
                        <div className="sm:col-span-2 xl:col-span-3">
                          <span className="text-slate-400">Student profile: </span>
                          <span className="text-white">
                            {[
                              selected.studentProfile.grade ? `Grade ${selected.studentProfile.grade}` : '',
                              selected.studentProfile.curriculum,
                            ].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* Customer Booking History Section */}
                  <div className="p-6">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <h3 className="text-xs font-semibold text-slate-300">Recent service requests</h3>
                        <p className="mt-0.5 text-xs text-slate-400">
                          Latest {formatCount(selectedRequests.length)} matched request{selectedRequests.length === 1 ? '' : 's'} for this customer
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                        <UserCheck className="h-3.5 w-3.5 text-teal-300" />
                        <span className="font-mono tabular-nums">
                          {formatCount(selectedRewards?.eligibleCompletedPaidBookings || 0)} paid bookings
                        </span>
                      </span>
                    </div>

                    {selectedRequests.length ? (
                      <div className="mt-4 overflow-x-auto">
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
                            {selectedRequests.slice(0, 10).map((req) => (
                              <tr key={req.id}>
                                <td className="py-3 pr-3">
                                  <p className="font-medium text-white">
                                    {req.serviceName}
                                    {req.selectedOptionTitle ? ` · ${req.selectedOptionTitle}` : ''}
                                  </p>
                                  <p className="mt-0.5 text-slate-400">
                                    {req.helperName ? `Helper: ${req.helperName}` : 'Unassigned'}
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
                      <p className="mt-4 border-t border-white/8 pt-4 text-xs text-slate-400">
                        No recent service requests recorded for this customer.
                      </p>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}
