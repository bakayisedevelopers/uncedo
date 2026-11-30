import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  BadgeCheck,
  ChevronRight,
  ClipboardList,
  FileText,
  Gift,
  Headphones,
  ImagePlus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  UserCircle2,
  Users,
} from 'lucide-react';
import {
  flattenProviderServices,
  listCustomerProfiles,
  listHelperProfiles,
  listRecentServiceRequests,
  listServiceCatalogSummaries,
  listSupportTicketSummaries,
} from '../services/adminService';
import {
  customerPrimaryAddress,
  formatCount,
  formatCurrencyZar,
  formatRelativeTime,
  formatRequestStatusLabel,
  requestStatusTextClass,
  resolveHelperAccountMeta,
  resolveHelperAgreementMeta,
  resolveHelperClearanceMeta,
} from '../utils/adminFormat';
import { isPendingServiceOfferingStatus } from '../utils/moderationView';

const WORKSPACE_SHORTCUTS = [
  { to: '/helpers', title: 'Helpers directory', detail: 'Compliance, offerings, and verification queue', icon: Users },
  { to: '/customers', title: 'Customers directory', detail: 'Profiles, saved addresses, wallets, and bookings', icon: UserCircle2 },
  { to: '/services', title: 'Service catalog', detail: 'Pricing rules, intake trees, and reels copy', icon: BadgeCheck },
  { to: '/services/bulk-images', title: 'Bulk image studio', detail: 'Upload and assign images across catalog services', icon: ImagePlus },
  { to: '/helper-agreements', title: 'Helper agreements', detail: 'Publish updated terms and track signatures', icon: FileText },
  { to: '/support', title: 'Support inbox', detail: 'Respond to live WhatsApp and customer tickets', icon: Headphones },
  { to: '/rewards', title: 'Rewards operations', detail: 'Adjust points, membership rules, and referrals', icon: Gift },
  { to: '/logs', title: 'System logs', detail: 'Inspect frontend diagnostics and operational events', icon: Terminal },
];

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading operations overview">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((slot) => (
          <div key={slot} className="h-[132px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70 p-5" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.45fr_0.95fr]">
        <div className="h-[420px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
        <div className="h-[420px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const [helpers, setHelpers] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [requests, setRequests] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [catalogSummary, setCatalogSummary] = useState({ total: 0, active: 0, approved: 0, pendingApproval: 0, optionCount: 0 });
  const [queueTab, setQueueTab] = useState('offerings');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const [helpersRes, customersRes, requestsRes, ticketsRes, catalogRes] = await Promise.allSettled([
        listHelperProfiles(),
        listCustomerProfiles(),
        listRecentServiceRequests(150),
        listSupportTicketSummaries(60),
        listServiceCatalogSummaries(),
      ]);

      if (helpersRes.status === 'rejected' && customersRes.status === 'rejected') {
        throw helpersRes.reason || customersRes.reason || new Error('Unable to load operations data.');
      }

      setHelpers(helpersRes.status === 'fulfilled' ? helpersRes.value : []);
      setCustomers(customersRes.status === 'fulfilled' ? customersRes.value : []);
      setRequests(requestsRes.status === 'fulfilled' ? requestsRes.value : []);
      setTickets(ticketsRes.status === 'fulfilled' ? ticketsRes.value : []);
      if (catalogRes.status === 'fulfilled' && catalogRes.value) {
        setCatalogSummary(catalogRes.value);
      }
    } catch (error) {
      setLoadError(error?.message || 'Unable to load platform overview.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const metrics = useMemo(() => {
    const serviceRows = flattenProviderServices(helpers);
    const pendingOfferings = serviceRows.filter((row) => isPendingServiceOfferingStatus(row.offeringStatus));
    const approvedOfferings = serviceRows.filter((row) => row.offeringStatus === 'approved' && row.offeringActive !== false);
    const suspendedHelpers = helpers.filter((item) => item.suspended || item.adminStatus === 'suspended');
    const verifiedHelpers = helpers.filter((item) => String(item.verificationStatus || '').toLowerCase() === 'verified');
    const businessHelpers = helpers.filter((item) => String(item.providerType || '').toLowerCase() === 'business');
    const onlineHelpers = helpers.filter((item) => String(item.onlineStatus || '').toLowerCase() === 'online');
    const clearanceQueue = helpers.filter((item) => resolveHelperClearanceMeta(item).pending);
    const clearanceApproved = helpers.filter((item) => resolveHelperClearanceMeta(item).approved);
    const agreementCurrent = helpers.filter((item) => resolveHelperAgreementMeta(item).current);

    const businessCustomers = customers.filter((item) => String(item.customerProfile?.customerType || '').toLowerCase() === 'business' || Boolean(item.customerProfile?.businessName));
    const customersWithAddress = customers.filter((item) => Boolean(customerPrimaryAddress(item)));
    const totalCustomerWallet = customers.reduce((sum, item) => sum + (Number(item.wallet?.balance || 0) || 0), 0);

    const activeStatuses = new Set(['collecting_details', 'matching', 'helper_found', 'accepted', 'arrived', 'in_progress']);
    const activeRequests = requests.filter((req) => activeStatuses.has(req.status));
    const completedRequests = requests.filter((req) => req.status === 'completed');
    const requestVolumeZar = completedRequests.reduce((sum, req) => sum + (Number(req.totalAmount || 0) || 0), 0);

    const openTickets = tickets.filter((ticket) => !['resolved', 'closed'].includes(ticket.status));

    const cityMap = new Map();
    helpers.forEach((item) => {
      const city = String(item.city || '').trim();
      if (!city) return;
      const entry = cityMap.get(city) || { city, helpers: 0, customers: 0 };
      entry.helpers += 1;
      cityMap.set(city, entry);
    });
    customers.forEach((item) => {
      const city = String(item.city || '').trim();
      if (!city) return;
      const entry = cityMap.get(city) || { city, helpers: 0, customers: 0 };
      entry.customers += 1;
      cityMap.set(city, entry);
    });
    const topCities = [...cityMap.values()]
      .sort((a, b) => (b.helpers + b.customers) - (a.helpers + a.customers))
      .slice(0, 6);

    const serviceMap = new Map();
    serviceRows.forEach((row) => {
      const key = row.serviceId || row.serviceName;
      if (!key) return;
      const entry = serviceMap.get(key) || { serviceId: row.serviceId, serviceName: row.serviceName || key, total: 0, approved: 0, pending: 0 };
      entry.total += 1;
      if (row.offeringStatus === 'approved' && row.offeringActive !== false) entry.approved += 1;
      if (isPendingServiceOfferingStatus(row.offeringStatus)) entry.pending += 1;
      serviceMap.set(key, entry);
    });
    const topServices = [...serviceMap.values()]
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);

    return {
      serviceRows,
      pendingOfferings,
      approvedOfferings,
      suspendedHelpers,
      verifiedHelpers,
      businessHelpers,
      onlineHelpers,
      clearanceQueue,
      clearanceApproved,
      agreementCurrent,
      businessCustomers,
      customersWithAddress,
      totalCustomerWallet,
      activeRequests,
      completedRequests,
      requestVolumeZar,
      openTickets,
      topCities,
      topServices,
    };
  }, [customers, helpers, requests, tickets]);

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-teal-300">Marketplace operations</p>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Platform overview & moderation queues
          </h1>
          <p className="text-sm leading-6 text-slate-300">
            Live supply readiness, customer footprint, pending offering approvals, and recent booking activity across Firestore.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <Link
            to="/helpers"
            className="inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-slate-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            Review helpers
            <ArrowUpRight className="h-4 w-4 text-slate-400" />
          </Link>
          <button
            type="button"
            onClick={load}
            disabled={isLoading}
            className="inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh data
          </button>
        </div>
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
        <DashboardSkeleton />
      ) : (
        <>
          {/* Top 4-Column Operational KPI Strip */}
          <section aria-label="Key platform metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-5">
              <p className="text-xs font-medium text-slate-400">Helpers onboarded</p>
              <p className="mt-2 font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
                {formatCount(helpers.length)}
              </p>
              <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300 tabular-nums">
                <span className="text-emerald-400">{formatCount(metrics.verifiedHelpers.length)} verified</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>{formatCount(metrics.onlineHelpers.length)} online</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>{formatCount(metrics.businessHelpers.length)} business</span>
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-5">
              <p className="text-xs font-medium text-slate-400">Customers</p>
              <p className="mt-2 font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
                {formatCount(customers.length)}
              </p>
              <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300 tabular-nums">
                <span>{formatCount(metrics.customersWithAddress.length)} with address</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>{formatCount(metrics.businessCustomers.length)} business</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>{formatCurrencyZar(metrics.totalCustomerWallet)} wallets</span>
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-5">
              <p className="text-xs font-medium text-slate-400">Moderation backlog</p>
              <p className="mt-2 font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
                {formatCount(metrics.pendingOfferings.length + metrics.clearanceQueue.length)}
              </p>
              <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300 tabular-nums">
                <span className={metrics.pendingOfferings.length ? 'text-amber-400' : 'text-slate-300'}>
                  {formatCount(metrics.pendingOfferings.length)} offerings
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className={metrics.clearanceQueue.length ? 'text-amber-400' : 'text-slate-300'}>
                  {formatCount(metrics.clearanceQueue.length)} clearances
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className={metrics.suspendedHelpers.length ? 'text-rose-400' : 'text-slate-400'}>
                  {formatCount(metrics.suspendedHelpers.length)} suspended
                </span>
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/80 p-5">
              <p className="text-xs font-medium text-slate-400">Recent requests & support</p>
              <p className="mt-2 font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
                {formatCount(requests.length)}
              </p>
              <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300 tabular-nums">
                <span className="text-teal-300">{formatCount(metrics.activeRequests.length)} active</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>{formatCurrencyZar(metrics.requestVolumeZar)} completed</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className={metrics.openTickets.length ? 'text-amber-400' : 'text-slate-400'}>
                  {formatCount(metrics.openTickets.length)} open tickets
                </span>
              </p>
            </div>
          </section>

          {/* Main Operational Workspace */}
          <section className="grid gap-6 xl:grid-cols-[1.45fr_0.95fr]">
            {/* Left: Actionable Moderation & Request Queue */}
            <div className="rounded-2xl border border-white/10 bg-ink-800/75">
              <div className="flex flex-col gap-3 border-b border-white/10 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold text-white">Operational action queue</h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Switch between pending helper offerings, police clearances, and recent customer bookings.
                  </p>
                </div>

                <div className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-ink-900/80 p-1">
                  {[
                    { id: 'offerings', label: `Offerings (${formatCount(metrics.pendingOfferings.length)})` },
                    { id: 'clearances', label: `Clearances (${formatCount(metrics.clearanceQueue.length)})` },
                    { id: 'requests', label: `Requests (${formatCount(requests.length)})` },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setQueueTab(tab.id)}
                      className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                        queueTab === tab.id
                          ? 'bg-white/15 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {queueTab === 'offerings' ? (
                metrics.pendingOfferings.length ? (
                  <div className="divide-y divide-white/8">
                    {metrics.pendingOfferings.slice(0, 8).map((item) => (
                      <div
                        key={`${item.providerUid}-${item.offeringId}`}
                        className="flex flex-col gap-3 px-5 py-3.5 transition hover:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="truncate text-sm font-semibold text-white">
                              {item.serviceName}
                              {item.optionTitle ? ` — ${item.optionTitle}` : ''}
                            </span>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="text-xs font-medium text-amber-400">
                              {item.offeringStatus === 'review' ? 'In review' : 'Pending approval'}
                            </span>
                          </div>
                          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-400 tabular-nums">
                            <span className="text-slate-300">{item.providerName}</span>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span>{item.businessName || item.providerType || 'individual'}</span>
                            {item.city ? (
                              <>
                                <span aria-hidden="true" className="text-slate-600">·</span>
                                <span>{item.city}</span>
                              </>
                            ) : null}
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span>{formatCount(item.photos?.length || 0)} photo{item.photos?.length === 1 ? '' : 's'}</span>
                          </p>
                        </div>

                        <Link
                          to={`/helpers/${item.providerUid}?serviceId=${encodeURIComponent(item.serviceId || '')}`}
                          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:border-brand/40 hover:bg-brand/15"
                        >
                          Review
                          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                        </Link>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-5 py-12 text-center">
                    <p className="text-sm font-semibold text-white">All helper offerings are reviewed</p>
                    <p className="mt-1 text-xs text-slate-400">
                      New service submissions from helpers will appear here for moderation.
                    </p>
                    <Link
                      to="/helpers"
                      className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
                    >
                      Open helper directory
                    </Link>
                  </div>
                )
              ) : null}

              {queueTab === 'clearances' ? (
                metrics.clearanceQueue.length ? (
                  <div className="divide-y divide-white/8">
                    {metrics.clearanceQueue.slice(0, 8).map((helper) => {
                      const accountMeta = resolveHelperAccountMeta(helper);
                      const agreementMeta = resolveHelperAgreementMeta(helper);
                      return (
                        <div
                          key={helper.uid}
                          className="flex flex-col gap-3 px-5 py-3.5 transition hover:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2">
                              <span className="truncate text-sm font-semibold text-white">
                                {helper.fullName || helper.displayName || helper.email}
                              </span>
                              <span aria-hidden="true" className="text-slate-600">·</span>
                              <span className="text-xs font-medium text-amber-400">Clearance awaiting review</span>
                            </div>
                            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
                              <span>{helper.email || 'No email'}</span>
                              {helper.city ? (
                                <>
                                  <span aria-hidden="true" className="text-slate-600">·</span>
                                  <span>{helper.city}</span>
                                </>
                              ) : null}
                              <span aria-hidden="true" className="text-slate-600">·</span>
                              <span className={accountMeta.textClass}>{accountMeta.label}</span>
                              <span aria-hidden="true" className="text-slate-600">·</span>
                              <span className={agreementMeta.textClass}>{agreementMeta.label}</span>
                            </p>
                          </div>

                          <Link
                            to={`/helpers/${helper.uid}`}
                            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:border-brand/40 hover:bg-brand/15"
                          >
                            Inspect clearance
                            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                          </Link>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="px-5 py-12 text-center">
                    <p className="text-sm font-semibold text-white">No police clearances waiting</p>
                    <p className="mt-1 text-xs text-slate-400">
                      Uploaded helper clearance certificates pending verification will appear here.
                    </p>
                  </div>
                )
              ) : null}

              {queueTab === 'requests' ? (
                requests.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-slate-400">
                        <tr>
                          <th className="px-5 py-3 font-medium">Service</th>
                          <th className="px-3 py-3 font-medium">Status</th>
                          <th className="px-3 py-3 font-medium">Payment</th>
                          <th className="px-3 py-3 text-right font-medium">Total</th>
                          <th className="px-5 py-3 text-right font-medium">Updated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/8">
                        {requests.slice(0, 8).map((req) => (
                          <tr key={req.id} className="transition hover:bg-white/[0.03]">
                            <td className="px-5 py-3">
                              <p className="max-w-[260px] truncate font-medium text-white">
                                {req.serviceName}
                                {req.selectedOptionTitle ? ` · ${req.selectedOptionTitle}` : ''}
                              </p>
                              <p className="mt-0.5 max-w-[260px] truncate text-slate-400">
                                {req.customerName || req.customerId || 'Customer'}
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
                            <td className="px-5 py-3 text-right font-mono text-slate-400 tabular-nums whitespace-nowrap">
                              {formatRelativeTime(req.updatedAtMs || req.createdAtMs)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="px-5 py-12 text-center">
                    <ClipboardList className="mx-auto h-6 w-6 text-slate-500" />
                    <p className="mt-2 text-sm font-semibold text-white">No recent service requests found</p>
                    <p className="mt-1 text-xs text-slate-400">
                      Customer bookings will populate here automatically.
                    </p>
                  </div>
                )
              ) : null}
            </div>

            {/* Right: Supply Readiness & Compliance Breakdown */}
            <div className="rounded-2xl border border-white/10 bg-ink-800/75 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white">Supply & compliance readiness</h2>
                  <p className="mt-0.5 text-xs text-slate-400">Verification, legal terms, and catalog posture</p>
                </div>
                <ShieldCheck className="h-4 w-4 text-teal-300" />
              </div>

              <div className="mt-4 divide-y divide-white/8 border-y border-white/8">
                {[
                  {
                    label: 'Verified helpers',
                    count: metrics.verifiedHelpers.length,
                    total: helpers.length,
                    tone: 'bg-emerald-500',
                  },
                  {
                    label: 'Current helper agreement signed',
                    count: metrics.agreementCurrent.length,
                    total: helpers.length,
                    tone: 'bg-brand',
                  },
                  {
                    label: 'Police clearance approved',
                    count: metrics.clearanceApproved.length,
                    total: helpers.length,
                    tone: 'bg-teal-400',
                  },
                  {
                    label: 'Approved active offerings',
                    count: metrics.approvedOfferings.length,
                    total: metrics.serviceRows.length,
                    tone: 'bg-sky-400',
                  },
                ].map((item) => {
                  const pct = item.total > 0 ? Math.round((item.count / item.total) * 100) : 0;
                  return (
                    <div key={item.label} className="py-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-300">{item.label}</span>
                        <span className="font-mono text-white tabular-nums">
                          {formatCount(item.count)} / {formatCount(item.total)} ({pct}%)
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div className={`h-full rounded-full ${item.tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div className="border-b border-white/8 pb-2.5">
                  <p className="text-slate-400">Catalog services</p>
                  <p className="mt-1 font-mono text-base font-semibold text-white tabular-nums">
                    {formatCount(catalogSummary.active)} / {formatCount(catalogSummary.total)} active
                  </p>
                </div>
                <div className="border-b border-white/8 pb-2.5">
                  <p className="text-slate-400">Catalog options</p>
                  <p className="mt-1 font-mono text-base font-semibold text-white tabular-nums">
                    {formatCount(catalogSummary.optionCount)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400">Open support tickets</p>
                  <p className="mt-1 font-mono text-base font-semibold text-white tabular-nums">
                    {formatCount(metrics.openTickets.length)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400">Helpers online now</p>
                  <p className="mt-1 font-mono text-base font-semibold text-emerald-400 tabular-nums">
                    {formatCount(metrics.onlineHelpers.length)}
                  </p>
                </div>
              </div>

              {metrics.suspendedHelpers.length > 0 ? (
                <button
                  type="button"
                  onClick={() => navigate('/helpers?filter=suspended')}
                  className="mt-4 flex w-full items-start gap-3 rounded-xl border border-rose-500/25 bg-rose-500/10 p-3.5 text-left transition hover:bg-rose-500/15"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white">
                      {formatCount(metrics.suspendedHelpers.length)} suspended helper account{metrics.suspendedHelpers.length === 1 ? '' : 's'}
                    </p>
                    <p className="mt-0.5 text-xs text-rose-200/80">
                      Blocked from active dispatch and customer offers. Open Helpers directory to review.
                    </p>
                  </div>
                </button>
              ) : (
                <p className="mt-4 border-t border-white/8 pt-3 text-xs text-emerald-400">
                  No helper accounts are currently suspended.
                </p>
              )}
            </div>
          </section>

          {/* Bottom Footprint & Workspace Directory */}
          <section className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-ink-800/75 p-5">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-white">City coverage & demand</h2>
                  <p className="mt-0.5 text-xs text-slate-400">Helper and customer distribution by recorded city</p>
                </div>
                <Link to="/customers" className="text-xs font-medium text-teal-300 hover:underline">
                  View customers
                </Link>
              </div>

              {metrics.topCities.length ? (
                <table className="mt-2 w-full text-left text-xs">
                  <thead className="text-slate-400">
                    <tr>
                      <th className="py-2 font-medium">City</th>
                      <th className="py-2 text-right font-medium">Helpers</th>
                      <th className="py-2 text-right font-medium">Customers</th>
                      <th className="py-2 text-right font-medium">Total users</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {metrics.topCities.map((row) => (
                      <tr key={row.city}>
                        <td className="py-2.5 font-medium text-white">{row.city}</td>
                        <td className="py-2.5 text-right font-mono text-slate-300 tabular-nums">{formatCount(row.helpers)}</td>
                        <td className="py-2.5 text-right font-mono text-slate-300 tabular-nums">{formatCount(row.customers)}</td>
                        <td className="py-2.5 text-right font-mono font-medium text-white tabular-nums">
                          {formatCount(row.helpers + row.customers)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="py-8 text-center text-xs text-slate-400">
                  City distribution appears once helper or customer profiles include a city field.
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-white/10 bg-ink-800/75 p-5">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-white">Top offered services</h2>
                  <p className="mt-0.5 text-xs text-slate-400">Helper coverage across catalog services</p>
                </div>
                <Link to="/services" className="text-xs font-medium text-teal-300 hover:underline">
                  Manage catalog
                </Link>
              </div>

              {metrics.topServices.length ? (
                <table className="mt-2 w-full text-left text-xs">
                  <thead className="text-slate-400">
                    <tr>
                      <th className="py-2 font-medium">Service</th>
                      <th className="py-2 text-right font-medium">Approved</th>
                      <th className="py-2 text-right font-medium">Pending</th>
                      <th className="py-2 text-right font-medium">Offerings</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {metrics.topServices.map((row) => (
                      <tr key={row.serviceId || row.serviceName}>
                        <td className="py-2.5 font-medium text-white">{row.serviceName}</td>
                        <td className="py-2.5 text-right font-mono text-emerald-400 tabular-nums">{formatCount(row.approved)}</td>
                        <td className={`py-2.5 text-right font-mono tabular-nums ${row.pending ? 'text-amber-400' : 'text-slate-500'}`}>
                          {formatCount(row.pending)}
                        </td>
                        <td className="py-2.5 text-right font-mono font-medium text-white tabular-nums">{formatCount(row.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="py-8 text-center text-xs text-slate-400">
                  No helper service offerings recorded yet.
                </p>
              )}
            </div>
          </section>

          {/* Clean Workspace Navigation Grid */}
          <section className="rounded-2xl border border-white/10 bg-ink-800/75 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Operations shortcuts</h2>
              <span className="text-xs text-slate-400">Direct access across admin modules</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {WORKSPACE_SHORTCUTS.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className="group flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3.5 transition hover:border-brand/40 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <item.icon className="mt-0.5 h-4 w-4 shrink-0 text-teal-300 transition-transform group-hover:translate-x-0.5" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{item.title}</p>
                    <p className="mt-0.5 text-xs leading-5 text-slate-400">{item.detail}</p>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
