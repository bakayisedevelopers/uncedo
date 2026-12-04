import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, MessageSquare, RefreshCw, Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  listCustomerProfiles,
  listRecentServiceRequests,
} from '../services/adminService';
import { matchCustomerRequests } from '../utils/adminDirectory';
import {
  customerPrimaryAddress,
  extractCoordinatesLabel,
  formatCount,
  formatCurrencyZar,
  formatRelativeTime,
  toTimestampMs,
} from '../utils/adminFormat';

const FILTER_TABS = [
  { id: 'all', label: 'All customers' },
  { id: 'registered', label: 'Non-guest' },
  { id: 'guests', label: 'WhatsApp guests' },
  { id: 'wa_linked', label: 'WhatsApp linked' },
  { id: 'wa_unlinked', label: 'WhatsApp not linked' },
  { id: 'verifying', label: 'Verifying' },
  { id: 'business', label: 'Business' },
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
      <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
    </div>
  );
}

export default function CustomersPage() {
  const navigate = useNavigate();
  const [customers, setCustomers] = useState([]);
  const [requests, setRequests] = useState([]);
  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState('all');
  const [sortBy, setSortBy] = useState('updated');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const [customerRes, requestsRes] = await Promise.allSettled([
        listCustomerProfiles(),
        listRecentServiceRequests(200),
      ]);

      if (customerRes.status === 'rejected') {
        throw customerRes.reason || new Error('Unable to load customer profiles.');
      }

      setCustomers(customerRes.value || []);
      setRequests(requestsRes.status === 'fulfilled' ? requestsRes.value : []);
    } catch (error) {
      setLoadError(error?.message || 'Unable to load customers.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const enrichedCustomers = useMemo(() => customers.map((customer) => {
    const matchedRequests = matchCustomerRequests(customer, requests);
    const isGuest = Boolean(customer.isGuest);
    const isSuspended = Boolean(customer.suspended || customer.adminStatus === 'suspended');
    const isBusiness = isBusinessCustomer(customer);
    const primaryAddress = customerPrimaryAddress(customer);
    const coordinates = extractCoordinatesLabel(customer);
    const walletBalance = Number(customer.wallet?.balance || 0) || 0;
    const updatedAtMs = Math.max(
      toTimestampMs(customer.updatedAt || customer.lastActiveAt || customer.createdAt),
      Number(customer.whatsappLastSeenAtMs || 0) || 0,
    );
    const displayName = (
      customer.fullName
      || customer.displayName
      || customer.whatsappPreferredName
      || customer.whatsappProfileName
      || customer.email
      || customer.whatsappPhoneNumber
      || customer.phoneNumber
      || customer.uid
    );

    return {
      customer,
      matchedRequests,
      isGuest,
      isSuspended,
      isBusiness,
      primaryAddress,
      coordinates,
      walletBalance,
      updatedAtMs,
      displayName,
    };
  }), [customers, requests]);

  const filtered = useMemo(() => {
    const normalizedSearch = String(search || '').trim().toLowerCase();

    return enrichedCustomers
      .filter((item) => {
        const { customer, isGuest, isSuspended, isBusiness } = item;

        if (filterTab === 'registered' && isGuest) return false;
        if (filterTab === 'guests' && !isGuest) return false;
        if (filterTab === 'wa_linked' && (isGuest || !customer.whatsappLinked || !customer.whatsappPhoneNumber)) return false;
        if (filterTab === 'wa_unlinked' && (isGuest || (customer.whatsappLinked && customer.whatsappPhoneNumber))) return false;
        if (filterTab === 'verifying' && !customer.verifyingCustomer) return false;
        if (filterTab === 'business' && !isBusiness) return false;
        if (filterTab === 'suspended' && !isSuspended) return false;

        if (!normalizedSearch) return true;
        return [
          customer.uid,
          customer.identityId,
          item.displayName,
          customer.whatsappProfileName,
          customer.whatsappPreferredName,
          customer.email,
          customer.phoneNumber,
          customer.whatsappPhoneNumber,
          customer.referralCode,
          customer.customerProfile?.serviceAddress,
          customer.customerProfile?.businessName,
          customer.homeAddress,
          customer.city,
        ].some((value) => String(value || '').toLowerCase().includes(normalizedSearch));
      })
      .sort((left, right) => {
        if (sortBy === 'name') {
          return left.displayName.localeCompare(right.displayName);
        }
        if (sortBy === 'wallet') {
          if (right.walletBalance !== left.walletBalance) {
            return right.walletBalance - left.walletBalance;
          }
        }
        if (sortBy === 'bookings') {
          if (right.matchedRequests.length !== left.matchedRequests.length) {
            return right.matchedRequests.length - left.matchedRequests.length;
          }
        }
        return right.updatedAtMs - left.updatedAtMs;
      });
  }, [enrichedCustomers, filterTab, search, sortBy]);

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-teal-300">Customer directory</p>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Registered customers & WhatsApp guests
          </h1>
          <p className="text-sm leading-6 text-slate-300">
            Shows customer accounts only (excluding helpers and admins), including WhatsApp guests without a Firebase account and live WhatsApp link status. Click any row to open the full customer profile.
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
          <section className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-ink-800/75 p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <label className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name, email, WhatsApp number, address, or ID"
                  className="min-h-[40px] w-full rounded-xl border border-white/10 bg-ink-900/80 py-2 pl-10 pr-4 text-sm text-white outline-none placeholder:text-slate-500 focus:border-brand"
                />
              </label>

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
                  <option value="updated">Sort: Recently active</option>
                  <option value="bookings">Sort: Most bookings</option>
                  <option value="wallet">Sort: Wallet balance</option>
                  <option value="name">Sort: Name (A–Z)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 self-start rounded-xl border border-white/10 bg-ink-900/80 p-1">
              {FILTER_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterTab(tab.id)}
                  className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    filterTab === tab.id
                      ? 'bg-white/15 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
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
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/75">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-left text-xs">
                  <thead className="border-b border-white/10 bg-ink-900/50 text-slate-400">
                    <tr>
                      <th className="px-5 py-3.5 font-medium">Customer</th>
                      <th className="px-4 py-3.5 font-medium">Account status</th>
                      <th className="px-4 py-3.5 font-medium">WhatsApp link</th>
                      <th className="px-4 py-3.5 font-medium">Location</th>
                      <th className="px-4 py-3.5 text-right font-medium">Wallet & bookings</th>
                      <th className="px-5 py-3.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {filtered.map((item) => {
                      const { customer, matchedRequests, isGuest, isSuspended, isBusiness } = item;
                      const customerPath = `/customers/${encodeURIComponent(customer.uid)}`;
                      const hasLinkedWhatsApp = !isGuest && customer.whatsappLinked && Boolean(customer.whatsappPhoneNumber);

                      return (
                        <tr
                          key={customer.uid}
                          onClick={() => navigate(customerPath)}
                          className="cursor-pointer transition hover:bg-white/[0.03]"
                        >
                          <td className="px-5 py-4 align-top">
                            <div className="flex flex-wrap items-center gap-x-2">
                              <p className="text-sm font-semibold text-white">{item.displayName}</p>
                              {customer.verifyingCustomer ? (
                                <>
                                  <span aria-hidden="true" className="text-slate-600">·</span>
                                  <span className="rounded-md border border-teal-400/35 bg-teal-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-teal-200">
                                    Verifying
                                  </span>
                                </>
                              ) : null}
                              {isSuspended ? (
                                <>
                                  <span aria-hidden="true" className="text-slate-600">·</span>
                                  <span className="font-medium text-rose-400">Suspended</span>
                                </>
                              ) : null}
                            </div>
                            <p className="mt-0.5 text-slate-300">
                              {isBusiness ? (customer.customerProfile?.businessName || 'Business customer') : 'Personal customer'}
                              {customer.email ? ` · ${customer.email}` : ''}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              {customer.phoneNumber && customer.phoneNumber !== customer.whatsappPhoneNumber ? `Phone ${customer.phoneNumber} · ` : ''}
                              {customer.uid}
                            </p>
                          </td>

                          <td className="px-4 py-4 align-top whitespace-nowrap">
                            {isGuest ? (
                              <>
                                <p className="font-semibold text-amber-300">WhatsApp guest</p>
                                <p className="mt-1 text-slate-400">No Firebase account</p>
                              </>
                            ) : (
                              <>
                                <p className="font-semibold text-emerald-400">Non-guest user</p>
                                <p className="mt-1 text-slate-400">Registered Firebase account</p>
                              </>
                            )}
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              Active {formatRelativeTime(item.updatedAtMs)}
                            </p>
                          </td>

                          <td className="px-4 py-4 align-top whitespace-nowrap">
                            {isGuest ? (
                              <>
                                <p className="font-medium text-teal-300">Guest WhatsApp number</p>
                                <p className="mt-1 font-mono text-white tabular-nums">
                                  {customer.whatsappPhoneNumber || 'Number unavailable'}
                                </p>
                              </>
                            ) : hasLinkedWhatsApp ? (
                              <>
                                <p className="font-semibold text-emerald-400">WhatsApp linked</p>
                                <p className="mt-1 font-mono text-white tabular-nums">
                                  {customer.whatsappPhoneNumber}
                                </p>
                              </>
                            ) : (
                              <>
                                <p className="font-medium text-slate-400">Not linked</p>
                                <p className="mt-1 text-slate-500">No linked WhatsApp number</p>
                              </>
                            )}
                          </td>

                          <td className="px-4 py-4 align-top">
                            <p className="max-w-[240px] truncate text-slate-200">
                              {item.primaryAddress || 'No address recorded'}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              {item.coordinates || (customer.city ? customer.city : 'Coordinates not captured')}
                            </p>
                          </td>

                          <td className="px-4 py-4 text-right align-top whitespace-nowrap font-mono tabular-nums">
                            <p className={`text-sm font-semibold ${item.walletBalance < 0 ? 'text-rose-400' : 'text-white'}`}>
                              {formatCurrencyZar(item.walletBalance)}
                            </p>
                            <p className="mt-1 text-slate-300">
                              {formatCount(matchedRequests.length)} request{matchedRequests.length === 1 ? '' : 's'}
                            </p>
                          </td>

                          <td className="px-5 py-4 text-right align-top whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              {(isGuest || hasLinkedWhatsApp || customer.identityId) ? (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    navigate(`${customerPath}/messages`);
                                  }}
                                  className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-teal-400/25 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-200 transition hover:bg-teal-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
                                >
                                  <MessageSquare className="h-3.5 w-3.5" />
                                  Messages
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  navigate(customerPath);
                                }}
                                className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:border-brand/40 hover:bg-brand/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                              >
                                Inspect
                                <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                              </button>
                            </div>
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
