import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Plus, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui';
import { flattenProviderServices, listHelperProfiles } from '../services/adminService';
import {
  buildServiceCatalogView,
  deleteServiceCatalogEntry,
  subscribeToServiceCatalog,
} from '../services/serviceCatalogService';
import { formatCount } from '../utils/adminFormat';
import {
  groupRowsByHelper,
  isPendingServiceOfferingStatus,
  matchesCatalogItem,
} from '../utils/moderationView';

const STATUS_TABS = [
  { id: 'all', label: 'All services' },
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'not_saved', label: 'Not saved' },
  { id: 'pending', label: 'Pending submissions' },
];

function ServicesSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading services catalog">
      <div className="h-[520px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
    </div>
  );
}

export default function ServicesPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [helpers, setHelpers] = useState([]);
  const [catalogEntries, setCatalogEntries] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortBy, setSortBy] = useState('category');
  const [isLoadingHelpers, setIsLoadingHelpers] = useState(true);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [serviceToDelete, setServiceToDelete] = useState(null);
  const [isDeletingService, setIsDeletingService] = useState(false);
  const [deleteErrorMessage, setDeleteErrorMessage] = useState('');
  const [statusBanner, setStatusBanner] = useState(() => (
    location.state?.deletedServiceLabel
      ? `"${location.state.deletedServiceLabel}" was deleted from the service catalog.`
      : ''
  ));

  const loadHelpers = useCallback(async () => {
    setIsLoadingHelpers(true);
    setLoadError('');
    try {
      const items = await listHelperProfiles();
      setHelpers(items || []);
    } catch (error) {
      setLoadError(error?.message || 'Unable to load helper submissions.');
    } finally {
      setIsLoadingHelpers(false);
    }
  }, []);

  useEffect(() => {
    loadHelpers();
  }, [loadHelpers]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe = () => {};

    const connect = async () => {
      setIsLoadingCatalog(true);
      try {
        const cleanup = await subscribeToServiceCatalog((items) => {
          if (!cancelled) {
            setCatalogEntries(items);
          }
          setIsLoadingCatalog(false);
        }, () => {
          if (!cancelled) {
            setCatalogEntries(buildServiceCatalogView([]));
          }
          setIsLoadingCatalog(false);
        });
        unsubscribe = typeof cleanup === 'function' ? cleanup : () => {};
      } catch (_error) {
        if (!cancelled) {
          setCatalogEntries(buildServiceCatalogView([]));
          setIsLoadingCatalog(false);
        }
      }
    };

    connect();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const allServiceRows = useMemo(() => flattenProviderServices(helpers), [helpers]);

  const serviceSummaries = useMemo(() => {
    return catalogEntries.map((item) => {
      const rows = allServiceRows.filter((row) => matchesCatalogItem(row, item));
      const helperGroups = groupRowsByHelper(rows);
      const pendingCount = rows.filter((row) => isPendingServiceOfferingStatus(row.offeringStatus)).length;

      return {
        item,
        rows,
        helperGroups,
        pendingCount,
      };
    });
  }, [allServiceRows, catalogEntries]);

  const filteredSummaries = useMemo(() => {
    const normalizedSearch = String(search || '').trim().toLowerCase();

    return serviceSummaries
      .filter(({ item, pendingCount }) => {
        if (statusFilter === 'active' && (!item.persisted || item.active === false)) return false;
        if (statusFilter === 'paused' && (!item.persisted || item.active !== false)) return false;
        if (statusFilter === 'not_saved' && item.persisted) return false;
        if (statusFilter === 'pending' && pendingCount === 0) return false;

        if (typeFilter === 'bundle' && item.type !== 'bundle') return false;
        if (typeFilter === 'standard' && item.type === 'bundle') return false;

        if (!normalizedSearch) return true;
        return [item.id, item.label, item.categoryName, item.description].some((value) => (
          String(value || '').toLowerCase().includes(normalizedSearch)
        ));
      })
      .sort((left, right) => {
        if (sortBy === 'pending') {
          if (right.pendingCount !== left.pendingCount) {
            return right.pendingCount - left.pendingCount;
          }
        }
        if (sortBy === 'helpers') {
          if (right.helperGroups.length !== left.helperGroups.length) {
            return right.helperGroups.length - left.helperGroups.length;
          }
        }
        if (sortBy === 'name') {
          return String(left.item.label || '').localeCompare(String(right.item.label || ''));
        }
        return `${left.item.categoryName || ''}-${left.item.label || ''}`.localeCompare(
          `${right.item.categoryName || ''}-${right.item.label || ''}`,
        );
      });
  }, [search, serviceSummaries, sortBy, statusFilter, typeFilter]);

  const referencingBundles = useMemo(() => {
    if (!serviceToDelete?.item?.id) return [];
    return catalogEntries.filter(
      (entry) => entry.type === 'bundle'
        && Array.isArray(entry.includedServiceIds)
        && entry.includedServiceIds.includes(serviceToDelete.item.id),
    );
  }, [catalogEntries, serviceToDelete]);

  const handleConfirmDeleteService = async () => {
    const targetItem = serviceToDelete?.item;
    if (!targetItem?.id || !targetItem.persisted) return;

    setIsDeletingService(true);
    setDeleteErrorMessage('');
    try {
      await deleteServiceCatalogEntry(targetItem.id);
      setServiceToDelete(null);
      setStatusBanner(`"${targetItem.label || targetItem.id}" was deleted from the service catalog.`);
    } catch (error) {
      setDeleteErrorMessage(error?.message || 'Unable to delete this service.');
    } finally {
      setIsDeletingService(false);
    }
  };

  const isLoading = isLoadingCatalog || isLoadingHelpers;
  const hasActiveFilters = Boolean(search || statusFilter !== 'all' || typeFilter !== 'all');

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-teal-300">Service catalog</p>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Catalog services, pricing & helper submissions
          </h1>
          <p className="text-sm leading-6 text-slate-300">
            Open any service to manage its catalog details, pricing inputs, bundle composition, images, and pending helper offerings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={loadHelpers}
            disabled={isLoadingHelpers}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isLoadingHelpers ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => navigate('/services/bulk-images')}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <Upload className="h-4 w-4 text-slate-300" />
            Bulk image upload
          </button>
          <button
            type="button"
            onClick={() => navigate('/services/new')}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <Plus className="h-4 w-4" />
            Create service
          </button>
        </div>
      </section>

      {statusBanner ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-200">
          <span>{statusBanner}</span>
          <button
            type="button"
            onClick={() => setStatusBanner('')}
            className="text-xs font-semibold text-emerald-100 hover:underline"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={loadHelpers}
            className="rounded-lg border border-rose-400/30 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500/20"
          >
            Retry
          </button>
        </div>
      ) : null}

      {isLoading ? (
        <ServicesSkeleton />
      ) : (
        <>
          <section className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-ink-800/75 p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <label className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search service name, category, description, or ID"
                  className="min-h-[40px] w-full rounded-xl border border-white/10 bg-ink-900/80 py-2 pl-10 pr-4 text-sm text-white outline-none placeholder:text-slate-500 focus:border-brand"
                />
              </label>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <span className="font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                  {formatCount(filteredSummaries.length)} shown
                </span>
                <select
                  aria-label="Filter by service type"
                  value={typeFilter}
                  onChange={(event) => setTypeFilter(event.target.value)}
                  className="min-h-[40px] rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs font-medium text-white outline-none focus:border-brand"
                >
                  <option value="all">All types</option>
                  <option value="standard">Standard</option>
                  <option value="bundle">Bundle</option>
                </select>
                <select
                  aria-label="Sort services"
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value)}
                  className="min-h-[40px] rounded-xl border border-white/10 bg-ink-900/80 px-3 py-2 text-xs font-medium text-white outline-none focus:border-brand"
                >
                  <option value="category">Sort: Category & name</option>
                  <option value="pending">Sort: Pending submissions</option>
                  <option value="helpers">Sort: Most helpers</option>
                  <option value="name">Sort: Name (A–Z)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 self-start rounded-xl border border-white/10 bg-ink-900/80 p-1">
              {STATUS_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    statusFilter === tab.id
                      ? 'bg-white/15 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </section>

          {!filteredSummaries.length ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
              <p className="text-base font-semibold text-white">
                {hasActiveFilters ? 'No services match your current filter' : 'No services found'}
              </p>
              <p className="mt-1 text-sm text-slate-400">
                {hasActiveFilters
                  ? 'Reset the search or filter options to view the full catalog.'
                  : 'Create a catalog service to make it available to helpers and customers.'}
              </p>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                    setTypeFilter('all');
                  }}
                  className="mt-4 inline-flex min-h-[40px] items-center rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
                >
                  Reset filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate('/services/new')}
                  className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-dark"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create service
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/75">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-left text-xs">
                  <thead className="border-b border-white/10 bg-ink-900/50 text-slate-400">
                    <tr>
                      <th className="px-5 py-3.5 font-medium">Service & category</th>
                      <th className="px-4 py-3.5 font-medium">Catalog status</th>
                      <th className="px-4 py-3.5 font-medium">Helper submissions</th>
                      <th className="px-5 py-3.5 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {filteredSummaries.map(({ item, helperGroups, pendingCount, rows }) => {
                      const imageCount = Array.isArray(item.images) ? item.images.length : 0;
                      const isBundle = item.type === 'bundle';
                      const statusLabel = !item.persisted
                        ? 'Not added'
                        : item.active === false
                          ? 'Saved · Paused'
                          : 'Saved · Active';
                      const statusTone = !item.persisted
                        ? 'text-slate-400'
                        : item.active === false
                          ? 'text-amber-400'
                          : 'text-emerald-400';

                      return (
                        <tr
                          key={item.id}
                          onClick={() => navigate(`/services/${item.id}`)}
                          className="cursor-pointer transition hover:bg-white/[0.03]"
                        >
                          <td className="px-5 py-4 align-top">
                            <div className="flex flex-wrap items-center gap-x-2">
                              <p className="text-sm font-semibold text-white">{item.label}</p>
                              <span aria-hidden="true" className="text-slate-600">·</span>
                              <span className={isBundle ? 'font-medium text-teal-300' : 'text-slate-400'}>
                                {isBundle ? 'Bundle' : 'Standard'}
                              </span>
                            </div>
                            <p className="mt-0.5 max-w-[460px] truncate text-slate-300">
                              {item.categoryName || 'Service'}
                              {item.description ? ` · ${item.description}` : ' · No description yet.'}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              {item.id}
                            </p>
                          </td>

                          <td className="px-4 py-4 align-top whitespace-nowrap">
                            <p className={`font-semibold ${statusTone}`}>
                              {statusLabel}
                            </p>
                            <p className="mt-1 text-slate-400">
                              {item.persisted ? 'Saved in Firestore' : 'Code fallback only'}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                              {formatCount(imageCount)} image{imageCount === 1 ? '' : 's'}
                            </p>
                            {item.persisted && item.cardPaymentEnabled === false ? (
                              <p className="mt-1 text-[11px] font-medium text-amber-300">
                                Cash only · Card disabled
                              </p>
                            ) : null}
                          </td>

                          <td className="px-4 py-4 align-top whitespace-nowrap font-mono tabular-nums">
                            <p className={`font-semibold ${pendingCount > 0 ? 'text-amber-400' : 'text-slate-400'}`}>
                              {formatCount(pendingCount)} pending
                            </p>
                            <p className="mt-1 text-slate-300">
                              {formatCount(rows.length)} submission{rows.length === 1 ? '' : 's'}
                            </p>
                            <p className="mt-1 text-[11px] text-slate-500">
                              {formatCount(helperGroups.length)} helper{helperGroups.length === 1 ? '' : 's'}
                            </p>
                          </td>

                          <td className="px-5 py-4 text-right align-top whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  navigate(`/services/${item.id}`);
                                }}
                                className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:border-brand/40 hover:bg-brand/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                              >
                                Inspect
                                <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                              </button>
                              {item.persisted ? (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setDeleteErrorMessage('');
                                    setServiceToDelete({ item, helperGroups, rows });
                                  }}
                                  title={`Delete ${item.label}`}
                                  aria-label={`Delete ${item.label}`}
                                  className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Delete
                                </button>
                              ) : null}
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

      <ConfirmDialog
        open={Boolean(serviceToDelete)}
        title={serviceToDelete ? `Delete "${serviceToDelete.item.label || serviceToDelete.item.id}"?` : 'Delete service?'}
        description="This permanently removes the service from the live Firestore catalog so it will no longer appear in the admin, helper, or customer flows."
        details={serviceToDelete ? [
          `Service ID: ${serviceToDelete.item.id}`,
          ...(serviceToDelete.helperGroups.length
            ? [`${serviceToDelete.helperGroups.length} helper profile${serviceToDelete.helperGroups.length === 1 ? '' : 's'} currently have ${serviceToDelete.rows.length} submission${serviceToDelete.rows.length === 1 ? '' : 's'} linked to this service.`]
            : []),
          ...(referencingBundles.length
            ? [`Included in ${referencingBundles.length} bundle${referencingBundles.length === 1 ? '' : 's'} (${referencingBundles.map((b) => b.label).join(', ')}). It will be removed from those bundles.`]
            : []),
          'This action cannot be undone.',
        ] : []}
        confirmLabel="Delete service"
        cancelLabel="Cancel"
        tone="danger"
        isBusy={isDeletingService}
        errorMessage={deleteErrorMessage}
        onCancel={() => {
          if (!isDeletingService) {
            setServiceToDelete(null);
            setDeleteErrorMessage('');
          }
        }}
        onConfirm={handleConfirmDeleteService}
      />
    </div>
  );
}
