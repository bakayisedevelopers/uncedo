import { syncWebPreferences } from '../services/webPreferenceSync';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ServiceReelsView from '../components/ServiceReelsView';
import WhatsAppIcon from '../components/WhatsAppIcon';
import { UNCEDO_WHATSAPP_BOOK_URL } from '../components/Navbar';
import { useAuth } from '../context/AuthContext';
import {
  fetchLiveServiceFeed,
  fetchUserLikedServiceOptionIds,
  filterBrowseServiceOptions,
  findMatchingServiceOptionId,
  loadDeviceMlProfile,
  loadLikedServiceOptionIds,
  mergeItemsWithStatsMap,
  mergeLikedServiceOptionIdSets,
  rankFeedItems,
  variationContext,
  recordDeviceMlEvent,
  saveLikedServiceOptionIds,
  saveUserLikedServiceOptionIds,
  subscribeToPicturedServiceOptions,
  subscribeToServiceOptionStats,
} from '../services/serviceCatalogWebService';

export default function HomeReelsPage() {
  const { user, initializing } = useAuth();
  const [readyForUid, setReadyForUid] = useState(null);
  const signedInUid = String(user?.firebaseUser?.uid || '').trim();
  const [searchParams, setSearchParams] = useSearchParams();
  const [options, setOptions] = useState([]);
  const [liveStatsMap, setLiveStatsMap] = useState(() => new Map());
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [likedIds, setLikedIds] = useState(() => loadLikedServiceOptionIds());
  const [brokenImageIds, setBrokenImageIds] = useState(() => new Set());
  const [feedItems, setFeedItems] = useState([]);
  const [feedVersion, setFeedVersion] = useState(0);
  const [activeSearchQuery, setActiveSearchQuery] = useState('');
  const [statusBanner, setStatusBanner] = useState('');
  const [publishedServiceIds, setPublishedServiceIds] = useState(null);
  const [blockedServiceIds, setBlockedServiceIds] = useState(() => new Set());

  const initializedFeedRef = useRef(false);
  const lastViewedIdRef = useRef('');
  const statusTimerRef = useRef(0);
  const usingLiveFeedRef = useRef(false);

  useEffect(() => {
    let active = true;
    let liveResolved = false;
    let fallbackResolved = false;
    let latestFallbackItems = [];
    let latestFallbackError = '';

    setLoading(true);
    setErrorMessage('');

    const syncFromSources = () => {
      if (!active || usingLiveFeedRef.current) return;
      if (liveResolved && fallbackResolved) {
        setOptions(latestFallbackItems);
        setErrorMessage(latestFallbackItems.length ? '' : latestFallbackError);
        setLoading(false);
      }
    };

    fetchLiveServiceFeed()
      .then((result) => {
        if (!active) return;
        liveResolved = true;
        if (result?.items?.length) {
          usingLiveFeedRef.current = true;
          setOptions(result.items);
          setErrorMessage('');
          setLoading(false);
          return;
        }
        syncFromSources();
      })
      .catch(() => {
        if (!active) return;
        liveResolved = true;
        syncFromSources();
      });

    const unsubscribe = subscribeToPicturedServiceOptions(
      (items) => {
        if (!active) return;
        fallbackResolved = true;
        latestFallbackItems = items;
        if (usingLiveFeedRef.current) {
          return;
        }
        syncFromSources();
      },
      (err) => {
        if (!active) return;
        fallbackResolved = true;
        latestFallbackError = err?.message || 'Unable to load services right now.';
        syncFromSources();
      },
      (ids) => {
        if (!active) return;
        setPublishedServiceIds(ids);
      },
    );

    const unsubscribeStats = subscribeToServiceOptionStats(
      (statsMap) => {
        if (!active) return;
        setLiveStatsMap(statsMap);
      },
      () => {},
    );

    return () => {
      active = false;
      unsubscribe?.();
      unsubscribeStats?.();
    };
  }, []);

  useEffect(() => {
    if (!signedInUid) return;
    let active = true;
    fetchUserLikedServiceOptionIds(signedInUid)
      .then((remoteLikes) => {
        if (!active) return;
        setLikedIds((prev) => {
          const merged = mergeLikedServiceOptionIdSets(prev, remoteLikes);
          saveLikedServiceOptionIds(merged);
          if (merged.size > remoteLikes.size) {
            saveUserLikedServiceOptionIds(signedInUid, merged);
          }
          return merged;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [signedInUid]);

  useEffect(() => () => {
    window.clearTimeout(statusTimerRef.current);
  }, []);

  const validOptions = useMemo(() => {
    const filtered = options.filter((item) => {
      if (brokenImageIds.has(item.id)) return false;
      const serviceKey = String(item?.serviceId || '').trim().toLowerCase();
      if (serviceKey && blockedServiceIds.has(serviceKey)) return false;
      if (publishedServiceIds instanceof Set && serviceKey && !publishedServiceIds.has(serviceKey)) {
        return false;
      }
      return true;
    });
    return mergeItemsWithStatsMap(filtered, liveStatsMap);
  }, [blockedServiceIds, brokenImageIds, liveStatsMap, options, publishedServiceIds]);

  useEffect(() => {
    if (initializing) return;
    let active = true;
    initializedFeedRef.current = false;
    setReadyForUid(null);
    // A slow or offline sync must not block the first page of recommendations.
    const fallback = setTimeout(() => { if (active) setReadyForUid(signedInUid); }, 750);
    syncWebPreferences(signedInUid).finally(() => {
      clearTimeout(fallback);
      if (!active) return;
      setReadyForUid(signedInUid);
      // If the cached feed is already visible, personalize only the unseen tail.
      if (initializedFeedRef.current) {
        const profile = loadDeviceMlProfile();
        setFeedItems(previous => {
          const end = Math.max(1, previous.findIndex(item => item.id === lastViewedIdRef.current) + 1);
          return [...previous.slice(0, end), ...rankFeedItems(previous.slice(end), profile)];
        });
      }
    });
    return () => { active = false; clearTimeout(fallback); };
  }, [signedInUid, initializing]);

  // Sync catalog updates without jolting active order once initialized
  useEffect(() => {
    if (loading || initializing || readyForUid !== signedInUid) return;
    if (!validOptions.length) {
      setFeedItems([]);
      return;
    }

    if (!initializedFeedRef.current) {
      initializedFeedRef.current = true;
      const requestedId = String(searchParams.get('service') || '').trim();
      const matchedId = findMatchingServiceOptionId(validOptions, requestedId);
      setFeedItems(
        rankFeedItems(validOptions, loadDeviceMlProfile(), {
          priorityId: matchedId || requestedId,
        }),
      );
      setFeedVersion((v) => v + 1);
      return;
    }

    const validMap = new Map(validOptions.map((item) => [item.id, item]));
    setFeedItems((prev) => {
      const updated = prev
        .map((entry) => validMap.get(entry.id))
        .filter(Boolean);
      const presentIds = new Set(updated.map((entry) => entry.id));

      if (activeSearchQuery) {
        const matchingNew = filterBrowseServiceOptions(validOptions, {
          searchQuery: activeSearchQuery,
        }).filter((entry) => !presentIds.has(entry.id));
        return [...updated, ...matchingNew];
      }

      const newlyAdded = validOptions.filter((entry) => !presentIds.has(entry.id));
      return [...updated, ...newlyAdded];
    });
  }, [activeSearchQuery, loading, initializing, readyForUid, signedInUid, searchParams, validOptions]);

  const showBanner = useCallback((message) => {
    window.clearTimeout(statusTimerRef.current);
    setStatusBanner(message);
    statusTimerRef.current = window.setTimeout(() => {
      setStatusBanner('');
    }, 4000);
  }, []);

  const syncServiceParam = useCallback(
    (serviceId) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (serviceId) {
            next.set('service', serviceId);
          } else {
            next.delete('service');
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const handleRefreshFeed = useCallback(
    (currentItemId = '') => {
      if (!validOptions.length) return;
      const nextList = rankFeedItems(validOptions, loadDeviceMlProfile(), {
        excludeFirstId: currentItemId,
      });
      setActiveSearchQuery('');
      setFeedItems(nextList);
      setFeedVersion((v) => v + 1);
      if (nextList[0]?.id) {
        syncServiceParam(nextList[0].id);
      }

      fetchLiveServiceFeed()
        .then((result) => {
          if (result?.items?.length) {
            usingLiveFeedRef.current = true;
            setOptions(result.items);
          }
        })
        .catch(() => {
          // Keep current options on transient refresh error
        });
    },
    [syncServiceParam, validOptions],
  );

  const handleApplySearch = useCallback(
    (query = '', priorityId = '') => {
      const cleanQuery = String(query || '').trim();
      if (!cleanQuery) {
        setStatusBanner('');
        handleRefreshFeed();
        return;
      }

      const matches = filterBrowseServiceOptions(validOptions, { searchQuery: cleanQuery });
      if (!matches.length) {
        recordDeviceMlEvent({ type: 'search', query: cleanQuery });
        showBanner(`No items found for "${cleanQuery}". Feed refreshed.`);
        const refreshed = rankFeedItems(validOptions, loadDeviceMlProfile());
        setActiveSearchQuery('');
        setFeedItems(refreshed);
        setFeedVersion((v) => v + 1);
        if (refreshed[0]?.id) {
          syncServiceParam(refreshed[0].id);
        }
        return;
      }

      const prioritizedMatch = priorityId ? matches.find((item) => item.id === priorityId) : matches[0];
      recordDeviceMlEvent({
        type: 'search',
        query: cleanQuery,
        serviceId: prioritizedMatch?.serviceId || '',
        optionId: prioritizedMatch?.optionId || '',
        ...(priorityId && prioritizedMatch ? variationContext(prioritizedMatch) : {}),
        categoryId: prioritizedMatch?.categoryId || '',
        title: prioritizedMatch?.title || '',
        categoryName: prioritizedMatch?.categoryName || '',
      });

      const orderedMatches = rankFeedItems(matches, loadDeviceMlProfile(), {
        priorityId,
        explorationJitter: 0.25,
      });

      setStatusBanner('');
      setActiveSearchQuery(cleanQuery);
      setFeedItems(orderedMatches);
      setFeedVersion((v) => v + 1);
      if (orderedMatches[0]?.id) {
        syncServiceParam(orderedMatches[0].id);
      }
    },
    [handleRefreshFeed, showBanner, syncServiceParam, validOptions],
  );

  const handleToggleLike = useCallback((id, event) => {
    event?.stopPropagation?.();
    setLikedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      saveLikedServiceOptionIds(next);
      if (signedInUid) {
        saveUserLikedServiceOptionIds(signedInUid, next);
      }
      return next;
    });
  }, [signedInUid]);

  const handleImageError = useCallback((id) => {
    setBrokenImageIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const handleActiveItemChange = useCallback(
    (item) => {
      if (!item?.id) return;
      lastViewedIdRef.current = item.id;
      if (String(searchParams.get('service') || '') !== item.id) {
        syncServiceParam(item.id);
      }
    },
    [searchParams, syncServiceParam],
  );

  const handleServiceUnavailable = useCallback(
    (item, message) => {
      const targetServiceId = String(item?.serviceId || '').trim().toLowerCase();
      if (targetServiceId) {
        setBlockedServiceIds((prev) => {
          if (prev.has(targetServiceId)) return prev;
          const next = new Set(prev);
          next.add(targetServiceId);
          return next;
        });
        setOptions((prev) =>
          prev.filter((entry) => String(entry?.serviceId || '').trim().toLowerCase() !== targetServiceId),
        );
      }
      showBanner(
        message
          || `${item?.parentServiceLabel || item?.title || 'This service'} is currently unpublished and no longer available.`,
      );
    },
    [showBanner],
  );

  if (loading || initializing || readyForUid !== signedInUid) {
    return (
      <div className="fixed inset-0 z-30 flex items-center justify-center bg-zinc-950 text-white md:p-4">
        <div className="relative h-full w-full overflow-hidden bg-zinc-900 md:h-[calc(100dvh-2rem)] md:max-w-[440px] md:rounded-3xl md:border md:border-white/15">
          <div className="absolute inset-x-0 bottom-[calc(2.35rem+env(safe-area-inset-bottom))] space-y-3 px-4 sm:px-5">
            <div className="h-3.5 w-28 animate-pulse rounded bg-white/15" />
            <div className="h-7 w-56 animate-pulse rounded bg-white/20" />
            <div className="h-11 w-full max-w-xs animate-pulse rounded-xl bg-emerald-700/60" />
          </div>
          <div className="absolute inset-x-0 bottom-[calc(0.4rem+env(safe-area-inset-bottom))] flex items-center justify-center gap-2.5 text-xs font-semibold text-white/80">
            <Link to="/about" className="py-0.5 hover:text-white">About</Link>
            <span aria-hidden="true" className="text-white/50">·</span>
            <Link to="/policies" className="py-0.5 hover:text-white">Policies</Link>
          </div>
        </div>
      </div>
    );
  }

  if (!feedItems.length) {
    return (
      <div className="fixed inset-0 z-30 flex items-center justify-center bg-zinc-950 px-6 text-white">
        <div className="w-full max-w-md rounded-3xl border border-white/15 bg-zinc-900 p-8 text-center">
          <img
            src="/uncedo-logo-white.png"
            alt="Uncedo"
            className="mx-auto h-8 w-auto object-contain"
          />
          <h1 className="mt-6 font-display text-2xl font-extrabold text-white">
            {errorMessage ? 'Unable to load services' : 'No visual services right now'}
          </h1>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            {errorMessage || 'Services with photos will appear here soon. You can book directly with Uncedo on WhatsApp anytime.'}
          </p>
          <div className="mt-6">
            <a
              href={UNCEDO_WHATSAPP_BOOK_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-brand-dark px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700"
            >
              <WhatsAppIcon className="h-4 w-4 shrink-0" />
              <span>Book on WhatsApp</span>
            </a>
          </div>
          <div className="mt-4 flex items-center justify-center gap-2.5 text-xs font-semibold text-white/80">
            <Link to="/about" className="hover:text-white hover:underline">About</Link>
            <span aria-hidden="true">·</span>
            <Link to="/policies" className="hover:text-white hover:underline">Policies</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ServiceReelsView
      mode="page"
      items={feedItems}
      allItems={validOptions}
      feedVersion={feedVersion}
      likedIds={likedIds}
      activeSearchQuery={activeSearchQuery}
      statusBanner={statusBanner}
      onDismissStatusBanner={() => setStatusBanner('')}
      onToggleLike={handleToggleLike}
      onImageError={handleImageError}
      onActiveItemChange={handleActiveItemChange}
      onRefreshFeed={handleRefreshFeed}
      onApplySearch={handleApplySearch}
      onServiceUnavailable={handleServiceUnavailable}
    />
  );
}
