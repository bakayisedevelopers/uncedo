import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Heart,
  Loader2,
  LogIn,
  MessageCircle,
  MoreHorizontal,
  RotateCcw,
  Search,
  Send,
  Share2,
  User,
  X,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import UncedoLogo from './UncedoLogo';
import WhatsAppIcon from './WhatsAppIcon';
import {
  askServiceOptionAi,
  buildFeedItemStatKey,
  buildShareServiceUrl,
  buildWhatsAppQuestionUrl,
  createFeedBookingLock,
  filterBrowseServiceOptions,
  formatCompactStatCount,
  loadServiceAiChats,
  normalizeItemStats,
  recordDeviceMlEvent,
  reportReelEngagement,
  resolveFeedItemVariationKey,
  saveServiceAiChats,
} from '../services/serviceCatalogWebService';

const QUICK_ASK_SUGGESTIONS = [
  'What is included?',
  'How does pricing work?',
  'How do I book?',
];

export default function ServiceReelsView({
  items = [],
  allItems = [],
  initialItemId = '',
  feedVersion = 0,
  likedIds = new Set(),
  mode = 'page', // 'page' | 'modal'
  activeSearchQuery = '',
  statusBanner = '',
  onDismissStatusBanner,
  onToggleLike,
  onImageError,
  onActiveItemChange,
  onRefreshFeed,
  onApplySearch,
  onServiceUnavailable,
  onClose,
}) {
  const scrollerRef = useRef(null);
  const chatMessagesEndRef = useRef(null);
  const loadedIdsRef = useRef(new Set());
  const desktopWheelAtRef = useRef(0);

  const initialIndex = useMemo(() => {
    if (!initialItemId) return 0;
    const found = items.findIndex((item) => item.id === initialItemId);
    return found >= 0 ? found : 0;
  }, [initialItemId, items]);

  const location = useLocation();
  const { user, initializing: authInitializing } = useAuth();
  const displayFirstName = useMemo(() => {
    const raw = String(user?.profile?.fullName || user?.profile?.displayName || user?.firebaseUser?.displayName || '').trim();
    return raw ? raw.split(/\s+/)[0] : 'Account';
  }, [user]);
  const loginState = useMemo(
    () => ({ from: `${location.pathname || '/'}${location.search || ''}` }),
    [location.pathname, location.search],
  );

  const [snappedIndex, setSnappedIndex] = useState(initialIndex);
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  const [copiedId, setCopiedId] = useState('');
  const [pulseHeartId, setPulseHeartId] = useState('');
  const [commentsItem, setCommentsItem] = useState(null);
  const [chatsByService, setChatsByService] = useState(() => loadServiceAiChats());
  const [draftQuestion, setDraftQuestion] = useState('');
  const [chatSendingServiceId, setChatSendingServiceId] = useState('');
  const [chatErrorByServiceId, setChatErrorByServiceId] = useState({});

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState(activeSearchQuery);
  const [lockingBookingId, setLockingBookingId] = useState('');
  const [bookingNotice, setBookingNotice] = useState('');
  const [statsOverridesByKey, setStatsOverridesByKey] = useState({});
  const statsRequestSeqRef = useRef({});
  const statsPendingCountRef = useRef({});
  const slideViewStartRef = useRef({ item: null, startedAtMs: 0 });

  const effectiveStatusBanner = statusBanner || bookingNotice;
  const handleDismissBanner = useCallback(() => {
    setBookingNotice('');
    onDismissStatusBanner?.();
  }, [onDismissStatusBanner]);

  const currentItem = items[snappedIndex] || items[0] || null;
  const currentStatKey = currentItem ? buildFeedItemStatKey(currentItem) : '';
  const currentItemStatsJson = currentItem ? JSON.stringify(normalizeItemStats(currentItem.stats)) : '';

  useEffect(() => {
    if (!currentStatKey || statsPendingCountRef.current[currentStatKey] > 0) return;
    setStatsOverridesByKey((prev) => {
      if (!prev[currentStatKey]) return prev;
      const next = { ...prev };
      delete next[currentStatKey];
      return next;
    });
  }, [currentItemStatsJson, currentStatKey]);

  const currentStats = useMemo(() => {
    if (!currentItem) return normalizeItemStats(null);
    return (currentStatKey && statsOverridesByKey[currentStatKey]) || normalizeItemStats(currentItem.stats);
  }, [currentItem, currentStatKey, statsOverridesByKey]);

  const applyStatDelta = useCallback((item, field, delta) => {
    if (!item?.serviceId || !field || !delta) return '';
    const statKey = buildFeedItemStatKey(item);
    if (!statKey) return '';
    setStatsOverridesByKey((prev) => {
      const base = prev[statKey] || normalizeItemStats(item.stats);
      return {
        ...prev,
        [statKey]: {
          ...base,
          [field]: Math.max(0, Number(base[field] || 0) + delta),
        },
      };
    });
    return statKey;
  }, []);

  const syncEngagementToServer = useCallback((item, action) => {
    if (!item?.serviceId) return;
    const statKey = buildFeedItemStatKey(item);
    if (!statKey) return;
    const seq = (statsRequestSeqRef.current[statKey] || 0) + 1;
    statsRequestSeqRef.current[statKey] = seq;
    statsPendingCountRef.current[statKey] = (statsPendingCountRef.current[statKey] || 0) + 1;
    reportReelEngagement({ item, action })
      .then((res) => {
        if (!res?.stats || statsRequestSeqRef.current[statKey] !== seq) return;
        setStatsOverridesByKey((prev) => ({
          ...prev,
          [statKey]: res.stats,
        }));
      })
      .catch(() => {})
      .finally(() => {
        statsPendingCountRef.current[statKey] = Math.max(0, (statsPendingCountRef.current[statKey] || 1) - 1);
      });
  }, []);

  const markImageLoaded = useCallback((id) => {
    if (!id || loadedIdsRef.current.has(id)) return;
    loadedIdsRef.current.add(id);
  }, []);

  // Lock body scroll in modal mode or full-screen reels page
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Reset scroll position cleanly whenever feedVersion or initialItemId resets the feed
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const slideHeight = scroller.clientHeight || window.innerHeight;
    scroller.scrollTo({
      top: initialIndex * slideHeight,
      behavior: 'auto',
    });
    setSnappedIndex(initialIndex);
  }, [feedVersion, initialIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep snappedIndex valid if items array shrinks
  useEffect(() => {
    if (!items.length) {
      if (mode === 'modal') {
        onClose?.();
      }
      return;
    }
    if (snappedIndex >= items.length) {
      setSnappedIndex(items.length - 1);
    }
  }, [items.length, mode, onClose, snappedIndex]);

  // Preload active image and adjacent slides so swiping feels instantaneous
  useEffect(() => {
    if (!currentItem) return;

    if (!loadedIdsRef.current.has(currentItem.id)) {
      const preloader = new window.Image();
      preloader.referrerPolicy = 'no-referrer';
      preloader.onload = () => markImageLoaded(currentItem.id);
      preloader.onerror = () => onImageError?.(currentItem.id);
      preloader.src = currentItem.imageUrl;
      if (preloader.complete && preloader.naturalWidth > 0) {
        markImageLoaded(currentItem.id);
      }
    }

    [items[snappedIndex + 1], items[snappedIndex - 1]].forEach((adjacent) => {
      if (!adjacent || loadedIdsRef.current.has(adjacent.id)) return;
      const warm = new window.Image();
      warm.referrerPolicy = 'no-referrer';
      warm.onload = () => markImageLoaded(adjacent.id);
      warm.src = adjacent.imageUrl;
    });
  }, [currentItem, items, markImageLoaded, onImageError, snappedIndex]);

  useEffect(() => {
    if (currentItem?.id) {
      onActiveItemChange?.(currentItem);
    }

    const nowMs = Date.now();
    const prev = slideViewStartRef.current;
    if (prev.item && prev.startedAtMs > 0 && prev.item.id !== currentItem?.id) {
      const dwellMs = nowMs - prev.startedAtMs;
      if (dwellMs >= 400) {
        recordDeviceMlEvent({
          type: 'dwell',
          serviceId: prev.item.serviceId,
          optionId: prev.item.optionId,
          variationKey: resolveFeedItemVariationKey(prev.item),
          feedItemId: prev.item.id,
          categoryId: prev.item.categoryId,
          title: prev.item.title,
          categoryName: prev.item.categoryName,
          priceValue: prev.item.priceValue,
          dwellMs,
          timestampMs: nowMs,
        });
      }
    }
    slideViewStartRef.current = {
      item: currentItem || null,
      startedAtMs: currentItem ? nowMs : 0,
    };
  }, [currentItem, onActiveItemChange]);

  useEffect(() => {
    if (typeof document === 'undefined' || !currentItem) return undefined;
    const defaultTitle = 'Uncedo — Book Everyday Services on WhatsApp';
    const defaultDescription =
      "WhatsApp is Uncedo's booking platform. Request trusted cleaning, yard care, beauty, tutoring, and everyday help in minutes without creating an account.";
    const defaultImage = `${window.location.origin}/assets/aistudio/IMG_0927_de515342.jpeg`;
    const nextTitle = `${currentItem.title} · ${currentItem.priceLabel} | Uncedo`;
    const nextDescription = String(currentItem.description || defaultDescription).trim();
    const rawImage = String(currentItem.imageUrl || '').trim();
    const nextImage = /^https?:\/\//i.test(rawImage)
      ? rawImage
      : rawImage.startsWith('/')
        ? `${window.location.origin}${rawImage}`
        : defaultImage;

    const setMeta = (selector, attr, key, value) => {
      let el = document.querySelector(selector);
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', value);
    };

    document.title = nextTitle;
    setMeta('meta[property="og:title"]', 'property', 'og:title', nextTitle);
    setMeta('meta[property="og:description"]', 'property', 'og:description', nextDescription);
    setMeta('meta[property="og:image"]', 'property', 'og:image', nextImage);
    setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', nextTitle);
    setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', nextDescription);
    setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', nextImage);

    return () => {
      if (mode === 'modal') {
        document.title = defaultTitle;
        setMeta('meta[property="og:title"]', 'property', 'og:title', defaultTitle);
        setMeta('meta[property="og:description"]', 'property', 'og:description', defaultDescription);
        setMeta('meta[property="og:image"]', 'property', 'og:image', defaultImage);
        setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', defaultTitle);
        setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', defaultDescription);
        setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', defaultImage);
      }
    };
  }, [currentItem, mode]);

  useEffect(() => () => {
    const prev = slideViewStartRef.current;
    if (prev.item && prev.startedAtMs > 0) {
      const dwellMs = Date.now() - prev.startedAtMs;
      if (dwellMs >= 400) {
        recordDeviceMlEvent({
          type: 'dwell',
          serviceId: prev.item.serviceId,
          optionId: prev.item.optionId,
          variationKey: resolveFeedItemVariationKey(prev.item),
          feedItemId: prev.item.id,
          categoryId: prev.item.categoryId,
          title: prev.item.title,
          categoryName: prev.item.categoryName,
          priceValue: prev.item.priceValue,
          dwellMs,
        });
      }
    }
  }, []);

  const scrollToSlide = useCallback(
    (nextIndex) => {
      if (!items.length) return;
      const clamped = Math.max(0, Math.min(nextIndex, items.length - 1));
      const scroller = scrollerRef.current;
      if (scroller && scroller.clientHeight > 0) {
        const slideHeight = scroller.clientHeight || window.innerHeight;
        scroller.scrollTo({
          top: clamped * slideHeight,
          behavior: 'smooth',
        });
      }
      setSnappedIndex(clamped);
    },
    [items.length],
  );

  const handleDesktopMediaWheel = useCallback(
    (event) => {
      if (items.length <= 1 || searchOpen || commentsItem) return;
      if (Math.abs(event.deltaY) < 18) return;
      const now = Date.now();
      if (now - desktopWheelAtRef.current < 280) return;
      desktopWheelAtRef.current = now;
      if (event.deltaY > 0 && snappedIndex < items.length - 1) {
        scrollToSlide(snappedIndex + 1);
      } else if (event.deltaY < 0 && snappedIndex > 0) {
        scrollToSlide(snappedIndex - 1);
      }
    },
    [commentsItem, items.length, scrollToSlide, searchOpen, snappedIndex],
  );

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (commentsItem) {
          setCommentsItem(null);
          return;
        }
        if (mode === 'modal') {
          onClose?.();
        }
        return;
      }

      if (searchOpen || commentsItem) return;

      if (event.key === 'ArrowDown' || event.key === 'PageDown') {
        event.preventDefault();
        scrollToSlide(snappedIndex + 1);
      } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
        event.preventDefault();
        scrollToSlide(snappedIndex - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [commentsItem, mode, onClose, scrollToSlide, searchOpen, snappedIndex]);

  const handleScroll = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const slideHeight = scroller.clientHeight || window.innerHeight;
    if (slideHeight > 0) {
      const nextIndex = Math.max(
        0,
        Math.min(items.length - 1, Math.round(scroller.scrollTop / slideHeight)),
      );
      if (nextIndex !== snappedIndex) {
        setSnappedIndex(nextIndex);
      }
    }
  };

  const handleLikeAction = useCallback((item, event) => {
    event?.stopPropagation?.();
    if (!item?.id) return;
    const wasLiked = likedIds.has(item.id);
    const action = wasLiked ? 'unlike' : 'like';
    onToggleLike?.(item.id, event);
    applyStatDelta(item, 'likes', wasLiked ? -1 : 1);
    recordDeviceMlEvent({
      type: action,
      serviceId: item.serviceId,
      optionId: item.optionId,
      variationKey: resolveFeedItemVariationKey(item),
      feedItemId: item.id,
      categoryId: item.categoryId,
      title: item.title,
      categoryName: item.categoryName,
      priceValue: item.priceValue,
    });
    syncEngagementToServer(item, action);
  }, [applyStatDelta, likedIds, onToggleLike, syncEngagementToServer]);

  const handleShare = async (item, event) => {
    event?.stopPropagation?.();
    if (!item) return;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const basePath = mode === 'page' ? '/share' : '/services';
    const shareUrl = buildShareServiceUrl(origin, item.id, basePath);
    const shareTitle = `${item.title} · ${item.priceLabel}`;
    const shareText = `Check out ${item.title} (${item.priceLabel}) on Uncedo`;

    const recordConfirmedShare = () => {
      applyStatDelta(item, 'shares', 1);
      recordDeviceMlEvent({
        type: 'share',
        serviceId: item.serviceId,
        optionId: item.optionId,
        variationKey: resolveFeedItemVariationKey(item),
        feedItemId: item.id,
        categoryId: item.categoryId,
        title: item.title,
        categoryName: item.categoryName,
        priceValue: item.priceValue,
      });
      syncEngagementToServer(item, 'share');
    };

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
        recordConfirmedShare();
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard?.writeText?.(shareUrl);
      setCopiedId(item.id);
      recordConfirmedShare();
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === item.id ? '' : curr));
      }, 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const toggleExpanded = (id, event) => {
    event?.stopPropagation?.();
    if (!id) return;
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleDoubleTapImage = (item) => {
    if (!item) return;
    if (!likedIds.has(item.id)) {
      handleLikeAction(item);
    }
    setPulseHeartId(item.id);
    window.setTimeout(() => {
      setPulseHeartId((curr) => (curr === item.id ? '' : curr));
    }, 650);
  };

  const handleBookOnWhatsApp = useCallback(async (item, event) => {
    event?.stopPropagation?.();
    if (!item || lockingBookingId) return;

    const itemId = item.id || 'booking';
    setLockingBookingId(itemId);
    setBookingNotice('');
    recordDeviceMlEvent({
      type: 'book_click',
      serviceId: item.serviceId,
      optionId: item.optionId,
      variationKey: resolveFeedItemVariationKey(item),
      feedItemId: item.id,
      categoryId: item.categoryId,
      title: item.title,
      categoryName: item.categoryName,
      priceValue: item.priceValue,
    });
    try {
      const result = await createFeedBookingLock(item);
      if (result?.unavailable) {
        const message = result.message
          || `${item.parentServiceLabel || item.title || 'This service'} is currently unpublished and unavailable to book.`;
        if (onServiceUnavailable) {
          onServiceUnavailable(item, message);
        } else {
          setBookingNotice(message);
        }
        return;
      }

      if (!result?.locked) {
        syncEngagementToServer(item, 'book_click');
      }

      const expiresAtMs = Number(item.quoteExpiresAtMs || 0);
      const hasFreshBatchLock = Boolean(
        item.quoteLockRef
        && item.whatsappUrl
        && (!expiresAtMs || Date.now() < expiresAtMs - 60_000),
      );
      const targetUrl = (result?.locked && result?.whatsappUrl)
        ? result.whatsappUrl
        : (hasFreshBatchLock ? item.whatsappUrl : (result?.whatsappUrl || item.whatsappUrl));
      if (targetUrl && typeof window !== 'undefined') {
        window.location.assign(targetUrl);
      }
    } finally {
      setLockingBookingId((curr) => (curr === itemId ? '' : curr));
    }
  }, [lockingBookingId, onServiceUnavailable, syncEngagementToServer]);

  const sendAskQuestion = useCallback(async (questionText, { appendUserTurn = true } = {}) => {
    const target = commentsItem;
    if (!target) return;
    const trimmed = String(questionText || '').trim();
    if (!trimmed || chatSendingServiceId === target.id) return;

    const targetKey = target.id;
    const existingMessages = Array.isArray(chatsByService[targetKey])
      ? chatsByService[targetKey]
      : [];

    const historyForApi = appendUserTurn
      ? existingMessages
      : existingMessages.slice(0, -1);

    if (appendUserTurn) {
      const userTurn = {
        id: `msg_${Date.now()}_u`,
        role: 'user',
        text: trimmed,
        createdAt: new Date().toLocaleTimeString('en-ZA', {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };

      setChatsByService((prev) => {
        const current = Array.isArray(prev[targetKey]) ? prev[targetKey] : [];
        const next = {
          ...prev,
          [targetKey]: [...current, userTurn].slice(-24),
        };
        saveServiceAiChats(next);
        return next;
      });
      setDraftQuestion('');
    }

    setChatErrorByServiceId((prev) => {
      if (!prev[targetKey]) return prev;
      const next = { ...prev };
      delete next[targetKey];
      return next;
    });
    setChatSendingServiceId(targetKey);

    const statKey = buildFeedItemStatKey(target);
    if (statKey) {
      statsPendingCountRef.current[statKey] = (statsPendingCountRef.current[statKey] || 0) + 1;
    }

    try {
      applyStatDelta(target, 'asks', 1);
      recordDeviceMlEvent({
        type: 'ask',
        serviceId: target.serviceId,
        optionId: target.optionId,
        variationKey: resolveFeedItemVariationKey(target),
        feedItemId: target.id,
        categoryId: target.categoryId,
        title: target.title,
        categoryName: target.categoryName,
        priceValue: target.priceValue,
        message: trimmed,
      });
      const response = await askServiceOptionAi({
        item: target,
        message: trimmed,
        history: historyForApi,
      });

      if (statKey && response?.stats) {
        setStatsOverridesByKey((prev) => ({
          ...prev,
          [statKey]: normalizeItemStats(response.stats),
        }));
      }

      const assistantTurn = {
        id: `msg_${Date.now()}_a`,
        role: 'assistant',
        text: response.reply,
        createdAt: new Date().toLocaleTimeString('en-ZA', {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };

      setChatsByService((prev) => {
        const current = Array.isArray(prev[targetKey]) ? prev[targetKey] : [];
        const next = {
          ...prev,
          [targetKey]: [...current, assistantTurn].slice(-24),
        };
        saveServiceAiChats(next);
        return next;
      });
    } catch (error) {
      applyStatDelta(target, 'asks', -1);
      setChatErrorByServiceId((prev) => ({
        ...prev,
        [targetKey]: {
          message: error?.message || 'Unable to get a response right now. Please try again.',
          failedQuestion: trimmed,
        },
      }));
    } finally {
      if (statKey) {
        statsPendingCountRef.current[statKey] = Math.max(0, (statsPendingCountRef.current[statKey] || 1) - 1);
      }
      setChatSendingServiceId((curr) => (curr === targetKey ? '' : curr));
    }
  }, [applyStatDelta, chatSendingServiceId, chatsByService, commentsItem]);

  const handleAskSubmit = (event) => {
    event.preventDefault();
    sendAskQuestion(draftQuestion);
  };

  const handleClearChat = (serviceKey) => {
    if (!serviceKey) return;
    setChatsByService((prev) => {
      if (!prev[serviceKey]) return prev;
      const next = { ...prev };
      delete next[serviceKey];
      saveServiceAiChats(next);
      return next;
    });
    setChatErrorByServiceId((prev) => {
      if (!prev[serviceKey]) return prev;
      const next = { ...prev };
      delete next[serviceKey];
      return next;
    });
  };

  const searchPool = allItems.length ? allItems : items;
  const searchPreviewResults = useMemo(() => {
    const trimmed = searchDraft.trim();
    if (!trimmed) return searchPool.slice(0, 12);
    return filterBrowseServiceOptions(searchPool, { searchQuery: trimmed });
  }, [searchDraft, searchPool]);

  const handleSearchSubmit = (event) => {
    event.preventDefault();
    setSearchOpen(false);
    onApplySearch?.(searchDraft.trim());
  };

  const handleSelectSearchPreview = (selectedItem) => {
    setSearchOpen(false);
    onApplySearch?.(searchDraft.trim(), selectedItem.id);
  };

  const activeChatMessages = useMemo(
    () => (commentsItem && Array.isArray(chatsByService[commentsItem.id]) ? chatsByService[commentsItem.id] : []),
    [chatsByService, commentsItem],
  );
  const isSendingChat = Boolean(commentsItem && chatSendingServiceId === commentsItem.id);
  const activeChatError = commentsItem ? chatErrorByServiceId[commentsItem.id] : null;

  useEffect(() => {
    if (!commentsItem) return;
    chatMessagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeChatError, activeChatMessages.length, commentsItem, isSendingChat]);

  const isLiked = currentItem ? likedIds.has(currentItem.id) : false;
  const isExpanded = currentItem ? expandedIds.has(currentItem.id) : false;
  const isCopied = currentItem ? copiedId === currentItem.id : false;
  const likesCountText = formatCompactStatCount(currentStats.likes);
  const sharesCountText = formatCompactStatCount(currentStats.shares);
  const asksCountText = formatCompactStatCount(currentStats.asks);
  const bookingsCountText = formatCompactStatCount(currentStats.bookings);
  const showParentName =
    currentItem?.parentServiceLabel
    && currentItem.parentServiceLabel.toLowerCase() !== currentItem.title.toLowerCase();

  return (
    <div
      className={`fixed inset-0 ${
        mode === 'modal' ? 'z-50' : 'z-30'
      } flex flex-col overflow-hidden bg-zinc-950 text-white`}
    >
      {/* MOBILE REELS STAGE (< md) */}
      <div className="relative h-full w-full overflow-hidden bg-zinc-900 md:hidden">
        {/* LAYER 1: Image-Only Scrolling Track (ONLY images swipe/move!) */}
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          className="h-full w-full snap-y snap-mandatory overflow-y-scroll [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {items.map((item) => (
            <div
              key={item.id}
              onDoubleClick={() => handleDoubleTapImage(item)}
              className="relative h-full w-full snap-start snap-always overflow-hidden bg-zinc-900"
            >
              <img
                src={item.imageUrl}
                alt={item.title}
                loading="eager"
                referrerPolicy="no-referrer"
                onLoad={() => markImageLoaded(item.id)}
                onError={() => onImageError?.(item.id)}
                className="h-full w-full select-none object-cover"
              />
            </div>
          ))}
        </div>

        {/* LAYER 2: Fixed Contrast Scrims */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-24 bg-gradient-to-b from-black/45 via-black/15 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[62%] bg-gradient-to-t from-black/95 via-black/60 to-transparent"
        />

        {/* Double-tap heart burst */}
        {currentItem && pulseHeartId === currentItem.id && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
          >
            <Heart className="h-20 w-20 animate-ping fill-emerald-400 text-emerald-400" />
          </div>
        )}

        {/* LAYER 3: Fixed Top Overlay (Top-Left White Logo + Top-Right Actions) */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 p-4 sm:p-5">
          {mode === 'page' ? (
            <Link
              to="/"
              aria-label="Uncedo home"
              className="pointer-events-auto inline-flex shrink-0 items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <UncedoLogo
                variant="white"
                className="h-6 w-auto drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] sm:h-7"
              />
            </Link>
          ) : (
            <div className="flex min-w-0 flex-col items-start gap-1">
              <UncedoLogo
                variant="white"
                className="h-5 w-auto drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] sm:h-6"
              />
              <div className="min-w-0 truncate text-xs font-semibold text-white/90 drop-shadow">
                <span>{currentItem?.categoryName || 'Service'}</span>
                <span className="mx-1.5 text-white/60" aria-hidden="true">·</span>
                <span className="tabular-nums text-white/75">
                  {snappedIndex + 1} / {items.length}
                </span>
              </div>
            </div>
          )}

          <div className="pointer-events-auto flex items-center gap-2">
            {activeSearchQuery && mode === 'page' && (
              <button
                type="button"
                onClick={() => {
                  setSearchDraft('');
                  onRefreshFeed?.(currentItem?.id);
                }}
                className="inline-flex min-h-[36px] items-center gap-1 px-2 py-1 text-xs font-semibold text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <span className="max-w-[110px] truncate">“{activeSearchQuery}”</span>
                <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>
            )}

            {mode === 'page' ? (
              <>
                {!authInitializing && (
                  user ? (
                    <Link
                      to="/account"
                      aria-label="Customer account"
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/20 px-3 text-xs font-bold text-emerald-100 shadow-sm backdrop-blur-md transition-colors hover:bg-emerald-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="max-w-[72px] truncate">{displayFirstName}</span>
                    </Link>
                  ) : (
                    <Link
                      to="/sign-in"
                      state={loginState}
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-white/25 bg-black/40 px-3 text-xs font-bold text-white shadow-sm backdrop-blur-md transition-colors hover:border-emerald-400/60 hover:bg-black/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Log in</span>
                    </Link>
                  )
                )}
                <button
                  type="button"
                  onClick={() => onRefreshFeed?.(currentItem?.id)}
                  aria-label="Refresh services feed"
                  title="Refresh services feed"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 hover:scale-110 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <RotateCcw className="h-5 w-5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchDraft(activeSearchQuery);
                    setSearchOpen(true);
                  }}
                  aria-label="Search services"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 hover:scale-110 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <Search className="h-5 w-5" aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close service viewer"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 hover:scale-110 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <X className="h-6 w-6" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Status Toast Banner (e.g. No items found -> feed refreshed, or unavailable service) */}
        {effectiveStatusBanner && (
          <div className="pointer-events-auto absolute inset-x-4 top-16 z-30 flex items-center justify-between gap-3 rounded-2xl border border-white/15 bg-zinc-900/90 px-4 py-3 text-xs font-medium text-white shadow-xl backdrop-blur-md">
            <span>{effectiveStatusBanner}</span>
            <button
              type="button"
              onClick={handleDismissBanner}
              aria-label="Dismiss notification"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/70 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* LAYER 4A: Fixed Bottom-Right Reels Action Column (Icon + Count Only) */}
        {currentItem && (
          <div
            className={`absolute right-3.5 z-20 flex flex-col items-center gap-4 sm:right-4 ${
              mode === 'page'
                ? 'bottom-[calc(1.25rem+env(safe-area-inset-bottom))]'
                : 'bottom-[calc(1rem+env(safe-area-inset-bottom))]'
            }`}
          >
            {/* 1. Like */}
            <button
              type="button"
              onClick={(event) => handleLikeAction(currentItem, event)}
              aria-pressed={isLiked}
              aria-label={isLiked ? `Unlike ${currentItem.title} (${likesCountText} likes)` : `Like ${currentItem.title} (${likesCountText} likes)`}
              className="group flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-1 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <Heart
                className={`h-7 w-7 drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 group-hover:scale-110 group-active:scale-90 ${
                  isLiked ? 'fill-emerald-500 text-emerald-500' : 'text-white'
                }`}
                aria-hidden="true"
              />
              <span className="text-[11px] font-bold tabular-nums leading-none tracking-tight text-white drop-shadow">
                {likesCountText}
              </span>
            </button>

            {/* 2. Share */}
            <button
              type="button"
              onClick={(event) => handleShare(currentItem, event)}
              aria-label={isCopied ? `Share link copied for ${currentItem.title} (${sharesCountText} shares)` : `Share ${currentItem.title} (${sharesCountText} shares)`}
              className="group flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-1 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {isCopied ? (
                <Check
                  className="h-6 w-6 text-emerald-300 drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 group-hover:scale-110 group-active:scale-90"
                  aria-hidden="true"
                />
              ) : (
                <Share2
                  className="h-6 w-6 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 group-hover:scale-110 group-active:scale-90"
                  aria-hidden="true"
                />
              )}
              <span className="text-[11px] font-bold tabular-nums leading-none tracking-tight text-white drop-shadow">
                {sharesCountText}
              </span>
            </button>

            {/* 3. Ask Uncedo Conversation */}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setCommentsItem(currentItem);
                setDraftQuestion('');
              }}
              aria-label={`Ask about ${currentItem.title} (${asksCountText} asks)`}
              className="group flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-1 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <MessageCircle
                className="h-6 w-6 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 group-hover:scale-110 group-active:scale-90"
                aria-hidden="true"
              />
              <span className="text-[11px] font-bold tabular-nums leading-none tracking-tight text-white drop-shadow">
                {asksCountText}
              </span>
            </button>

            {/* 4. Details Toggle */}
            <button
              type="button"
              onClick={(event) => toggleExpanded(currentItem.id, event)}
              aria-expanded={isExpanded}
              aria-label={isExpanded ? 'Show fewer details' : 'Show full details'}
              className="group flex min-h-[44px] min-w-[44px] flex-col items-center justify-center text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <MoreHorizontal
                className={`h-6 w-6 drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)] transition-transform duration-150 group-hover:scale-110 group-active:scale-90 ${
                  isExpanded ? 'text-emerald-300' : 'text-white'
                }`}
                aria-hidden="true"
              />
            </button>
          </div>
        )}

        {/* LAYER 4B: Fixed Bottom-Left Details Block + Book CTA */}
        {currentItem && (
          <div
            className={`pointer-events-none absolute inset-x-0 z-20 flex flex-col gap-2 px-4 pr-20 sm:px-5 sm:pr-24 ${
              mode === 'page'
                ? 'bottom-[calc(2.35rem+env(safe-area-inset-bottom))]'
                : 'bottom-[calc(1rem+env(safe-area-inset-bottom))]'
            }`}
          >
            <p className="truncate text-xs font-semibold text-emerald-300 drop-shadow">
              {currentItem.categoryName}
              {showParentName ? ` · ${currentItem.parentServiceLabel}` : ''}
            </p>

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h1 className="font-display text-xl font-extrabold leading-tight text-white drop-shadow sm:text-2xl">
                {currentItem.title}
              </h1>
              <span className="font-display text-base font-bold tabular-nums text-emerald-300 drop-shadow sm:text-lg">
                {currentItem.priceLabel}
              </span>
            </div>

            <p
              onClick={(event) => toggleExpanded(currentItem.id, event)}
              className={`pointer-events-auto cursor-pointer text-sm leading-relaxed text-zinc-100/95 drop-shadow ${
                isExpanded ? '' : 'line-clamp-2'
              }`}
            >
              {currentItem.description}
            </p>

            {isExpanded && Number(currentItem.travelFee || 0) > 0 && (
              <div className="space-y-1 text-xs leading-relaxed text-zinc-200/95 drop-shadow">
                <p className="text-emerald-200/95 tabular-nums">
                  Includes R{Math.round(Number(currentItem.travelFee))} travel fee (live pricing)
                </p>
              </div>
            )}

            <div className="pointer-events-auto pt-1">
              <button
                type="button"
                disabled={lockingBookingId === currentItem.id}
                onClick={(event) => handleBookOnWhatsApp(currentItem, event)}
                className="inline-flex min-h-[46px] w-full max-w-xs items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-brand-dark px-5 py-2.5 text-sm font-bold text-white shadow-lg transition-colors hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                {lockingBookingId === currentItem.id ? (
                  <>
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                    <span>Locking quote...</span>
                  </>
                ) : (
                  <>
                    <WhatsAppIcon className="h-4 w-4 shrink-0" />
                    <span>Book on WhatsApp</span>
                    <span aria-hidden="true" className="text-emerald-200/75">·</span>
                    <span className="tabular-nums text-emerald-100">{bookingsCountText}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* LAYER 4C: Centered About · Policies Text Links at Bottom */}
        {mode === 'page' && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[calc(0.4rem+env(safe-area-inset-bottom))] z-20 flex items-center justify-center">
            <div className="pointer-events-auto flex items-center gap-2.5 text-xs font-semibold text-white/85 drop-shadow">
              <Link
                to="/about"
                className="py-0.5 transition-colors hover:text-white hover:underline hover:underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                About
              </Link>
              <span aria-hidden="true" className="text-white/50">·</span>
              <Link
                to="/policies"
                className="py-0.5 transition-colors hover:text-white hover:underline hover:underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                Policies
              </Link>
            </div>
          </div>
        )}
      </div>

      {/* DESKTOP VIEW (>= md): Full Desktop Discovery & Booking Workspace */}
      <div className="hidden h-full w-full flex-col bg-zinc-950 md:flex">
        {/* Desktop Top Navigation & Search Header */}
        <header className="shrink-0 border-b border-white/10 bg-zinc-950/95 px-6 py-3.5 backdrop-blur-md">
          <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-6">
            <div className="flex shrink-0 items-center gap-4">
              {mode === 'page' ? (
                <Link
                  to="/"
                  aria-label="Uncedo home"
                  className="inline-flex items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <UncedoLogo variant="white" className="h-7 w-auto" />
                </Link>
              ) : (
                <>
                  <UncedoLogo variant="white" className="h-6 w-auto" />
                  <span aria-hidden="true" className="h-5 w-px bg-white/15" />
                  <div className="text-sm font-semibold text-zinc-300">
                    <span>{currentItem?.categoryName || 'Service'}</span>
                    <span className="mx-2 text-zinc-600" aria-hidden="true">·</span>
                    <span className="tabular-nums text-zinc-400">
                      {snappedIndex + 1} / {items.length}
                    </span>
                  </div>
                </>
              )}
            </div>

            {mode === 'page' && (
              <div className="flex max-w-md flex-1 items-center gap-2">
                <form
                  onSubmit={handleSearchSubmit}
                  className="relative flex flex-1 items-center"
                >
                  <Search
                    className="pointer-events-none absolute left-3.5 h-4 w-4 text-zinc-400"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchDraft}
                    onChange={(event) => setSearchDraft(event.target.value)}
                    placeholder="Search services (e.g. braids, cleaning)"
                    aria-label="Search services"
                    className="h-10 w-full rounded-xl border border-white/15 bg-zinc-900 pl-10 pr-9 text-sm text-white placeholder:text-zinc-500 transition-colors focus:border-emerald-400 focus:bg-zinc-900 focus:outline-none"
                  />
                  {(searchDraft || activeSearchQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchDraft('');
                        if (activeSearchQuery) {
                          onRefreshFeed?.(currentItem?.id);
                        }
                      }}
                      aria-label="Clear search"
                      className="absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </form>
                <button
                  type="button"
                  onClick={() => {
                    setSearchDraft(activeSearchQuery);
                    setSearchOpen(true);
                  }}
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 text-xs font-semibold text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Browse</span>
                </button>
              </div>
            )}

            <div className="flex shrink-0 items-center gap-4">
              {mode === 'page' ? (
                <>
                  <nav aria-label="Desktop navigation" className="flex items-center gap-5 text-sm font-medium text-zinc-300">
                    <Link to="/services" className="transition-colors hover:text-white">
                      All Services
                    </Link>
                    <Link to="/about" className="transition-colors hover:text-white">
                      About
                    </Link>
                    <Link to="/policies" className="transition-colors hover:text-white">
                      Policies
                    </Link>
                  </nav>
                  <button
                    type="button"
                    onClick={() => onRefreshFeed?.(currentItem?.id)}
                    aria-label="Refresh services feed"
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/10"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Refresh</span>
                  </button>
                  {!authInitializing && (
                    user ? (
                      <Link
                        to="/account"
                        className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3.5 text-xs font-bold text-emerald-200 transition-colors hover:bg-emerald-500/25 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="max-w-[110px] truncate">{displayFirstName}</span>
                      </Link>
                    ) : (
                      <Link
                        to="/sign-in"
                        state={loginState}
                        className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 text-xs font-bold text-emerald-200 transition-colors hover:border-emerald-400/70 hover:bg-emerald-500/25 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Log in</span>
                      </Link>
                    )
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close service viewer"
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 text-xs font-semibold text-white transition-colors hover:bg-white/10"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>Close</span>
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Desktop Status Banner */}
        {effectiveStatusBanner && (
          <div className="mx-auto mt-3 flex w-full max-w-7xl items-center justify-between gap-3 px-6">
            <div className="flex w-full items-center justify-between gap-3 rounded-2xl border border-white/15 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-100">
              <span>{effectiveStatusBanner}</span>
              <button
                type="button"
                onClick={handleDismissBanner}
                aria-label="Dismiss notification"
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Desktop Split Workspace */}
        {currentItem && (
          <main className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 items-stretch justify-center gap-8 overflow-hidden px-6 py-5">
            {/* Showcase Visual Panel + Prev/Next Controls */}
            <div className="flex min-h-0 flex-1 items-center justify-center gap-4">
              <div
                onWheel={handleDesktopMediaWheel}
                onDoubleClick={() => handleDoubleTapImage(currentItem)}
                className="relative flex h-full max-h-[820px] w-full max-w-[540px] cursor-pointer items-center justify-center overflow-hidden rounded-3xl border border-white/10 bg-zinc-900 shadow-2xl"
              >
                <img
                  key={currentItem.id}
                  src={currentItem.imageUrl}
                  alt={currentItem.title}
                  referrerPolicy="no-referrer"
                  onLoad={() => markImageLoaded(currentItem.id)}
                  onError={() => onImageError?.(currentItem.id)}
                  className="h-full w-full select-none object-cover"
                />

                {pulseHeartId === currentItem.id && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/15"
                  >
                    <Heart className="h-20 w-20 animate-ping fill-emerald-400 text-emerald-400" />
                  </div>
                )}

                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-start bg-gradient-to-t from-black/75 via-black/25 to-transparent px-5 pb-4 pt-10 text-xs font-medium text-white/85">
                  <span>Double-click photo to like · Scroll or use arrows</span>
                </div>
              </div>

              {items.length > 1 && (
                <div className="flex shrink-0 flex-col items-center gap-3">
                  <button
                    type="button"
                    disabled={snappedIndex <= 0}
                    onClick={() => scrollToSlide(snappedIndex - 1)}
                    aria-label="Previous service"
                    title="Previous service (Up arrow)"
                    className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-zinc-900 text-white transition-all hover:border-emerald-400/50 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <ChevronUp className="h-5 w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={snappedIndex >= items.length - 1}
                    onClick={() => scrollToSlide(snappedIndex + 1)}
                    aria-label="Next service"
                    title="Next service (Down arrow)"
                    className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-zinc-900 text-white transition-all hover:border-emerald-400/50 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <ChevronDown className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>

            {/* Right-Side Details & Booking Column */}
            <aside className="flex min-h-0 w-[380px] shrink-0 flex-col justify-between rounded-3xl border border-white/10 bg-zinc-900/75 p-6 backdrop-blur-sm lg:w-[440px]">
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-400">
                      {currentItem.categoryName}
                      {showParentName ? ` · ${currentItem.parentServiceLabel}` : ''}
                    </p>
                    {activeSearchQuery && mode === 'page' && (
                      <span className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                        Filtered: “{activeSearchQuery}”
                      </span>
                    )}
                  </div>
                  <h1 className="font-display text-2xl font-extrabold leading-tight text-white lg:text-3xl">
                    {currentItem.title}
                  </h1>
                </div>

                <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-xs font-semibold uppercase tracking-wider text-emerald-200/80">
                      Live estimate
                    </span>
                    <span className="font-display text-2xl font-extrabold tabular-nums text-emerald-300">
                      {currentItem.priceLabel}
                    </span>
                  </div>
                  {Number(currentItem.travelFee || 0) > 0 && (
                    <p className="mt-1 text-xs tabular-nums text-emerald-100/80">
                      Includes R{Math.round(Number(currentItem.travelFee))} travel fee
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <h2 className="text-xs font-bold uppercase tracking-[0.16em] text-zinc-400">
                    Overview
                  </h2>
                  <p className="text-sm leading-relaxed text-zinc-200">
                    {currentItem.description}
                  </p>
                </div>
              </div>

              <div className="mt-5 shrink-0 space-y-3 border-t border-white/10 pt-5">
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={(event) => handleLikeAction(currentItem, event)}
                    aria-pressed={isLiked}
                    title={isLiked ? 'Unlike' : 'Like'}
                    aria-label={isLiked ? `Unlike ${currentItem.title} (${likesCountText} likes)` : `Like ${currentItem.title} (${likesCountText} likes)`}
                    className={`inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2 text-xs font-semibold transition-colors ${
                      isLiked
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Heart className={`h-4 w-4 shrink-0 ${isLiked ? 'fill-emerald-400 text-emerald-400' : ''}`} aria-hidden="true" />
                    <span className="tabular-nums">{likesCountText}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(event) => handleShare(currentItem, event)}
                    title={isCopied ? 'Copied link' : 'Share'}
                    aria-label={isCopied ? `Share link copied for ${currentItem.title} (${sharesCountText} shares)` : `Share ${currentItem.title} (${sharesCountText} shares)`}
                    className={`inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2 text-xs font-semibold transition-colors ${
                      isCopied
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {isCopied ? (
                      <Check className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
                    ) : (
                      <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span className="tabular-nums">{sharesCountText}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setCommentsItem(currentItem);
                      setDraftQuestion('');
                    }}
                    title="Ask about this service"
                    aria-label={`Ask about ${currentItem.title} (${asksCountText} asks)`}
                    className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-2 text-xs font-semibold text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <MessageCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="tabular-nums">{asksCountText}</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={lockingBookingId === currentItem.id}
                  onClick={(event) => handleBookOnWhatsApp(currentItem, event)}
                  aria-label={`Book ${currentItem.title} on WhatsApp (${bookingsCountText} bookings)`}
                  className="inline-flex min-h-[50px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-brand-dark px-5 py-3 text-sm font-bold text-white shadow-lg transition-colors hover:bg-emerald-600 disabled:cursor-wait disabled:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  {lockingBookingId === currentItem.id ? (
                    <>
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                      <span>Locking quote...</span>
                    </>
                  ) : (
                    <>
                      <WhatsAppIcon className="h-4 w-4 shrink-0" />
                      <span>Book on WhatsApp</span>
                      <span aria-hidden="true" className="text-emerald-200/75">·</span>
                      <span className="tabular-nums text-emerald-100">{bookingsCountText}</span>
                    </>
                  )}
                </button>
              </div>
            </aside>
          </main>
        )}
      </div>

      {/* Search Overlay Component */}
      {searchOpen && (
        <div
          className="fixed inset-0 z-40 flex items-start justify-center bg-zinc-950/75 p-0 backdrop-blur-sm sm:p-6"
          onClick={() => setSearchOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Search services"
            className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-b-3xl border border-zinc-200 bg-white text-zinc-900 shadow-2xl sm:rounded-3xl"
            onClick={(event) => event.stopPropagation()}
          >
            <form
              onSubmit={handleSearchSubmit}
              className="flex items-center gap-2 border-b border-zinc-200 p-4"
            >
              <div className="relative flex flex-1 items-center">
                <Search
                  className="pointer-events-none absolute left-3.5 h-4 w-4 text-brand-dark"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  autoFocus
                  value={searchDraft}
                  onChange={(event) => setSearchDraft(event.target.value)}
                  placeholder="Search services (e.g. braids, laundry)"
                  className="min-h-[46px] w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-10 pr-9 text-sm font-medium text-zinc-900 placeholder:text-zinc-400 focus:border-brand-dark focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                />
                {searchDraft && (
                  <button
                    type="button"
                    onClick={() => setSearchDraft('')}
                    aria-label="Clear search query"
                    className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-700"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                className="inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-xl bg-brand-dark px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-emerald-800"
              >
                Search
              </button>

              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label="Close search"
                className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl border border-zinc-200 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>

            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              {searchPreviewResults.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="font-display text-sm font-bold text-zinc-900">
                    No matching services found
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Press Search to refresh the feed or try another keyword.
                  </p>
                </div>
              ) : (
                searchPreviewResults.map((result) => (
                  <button
                    key={result.id}
                    type="button"
                    onClick={() => handleSelectSearchPreview(result)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-left transition-colors hover:border-emerald-200 hover:bg-emerald-50/50"
                  >
                    <img
                      src={result.imageUrl}
                      alt={result.title}
                      referrerPolicy="no-referrer"
                      className="h-14 w-14 shrink-0 rounded-xl object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-sm font-bold text-zinc-950">
                        {result.title}
                      </p>
                      <p className="truncate text-xs text-zinc-500">
                        {result.categoryName}
                        {result.parentServiceLabel
                        && result.parentServiceLabel.toLowerCase() !== result.title.toLowerCase()
                          ? ` · ${result.parentServiceLabel}`
                          : ''}
                      </p>
                    </div>
                    <span className="shrink-0 font-display text-xs font-bold tabular-nums text-brand-dark">
                      {result.priceLabel}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Ask Uncedo Multi-Turn Conversation Slide-Up Drawer */}
      {commentsItem && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 backdrop-blur-[2px] md:items-center md:p-6"
          onClick={() => setCommentsItem(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reel-ask-title"
            className="flex h-[80vh] max-h-[640px] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-zinc-200 bg-white text-zinc-900 shadow-2xl md:rounded-3xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-brand-dark">
                  Ask Uncedo · {commentsItem.priceLabel}
                </p>
                <h3 id="reel-ask-title" className="truncate font-display text-base font-bold text-zinc-950">
                  {commentsItem.title}
                </h3>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {activeChatMessages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleClearChat(commentsItem.id)}
                    aria-label="Clear conversation"
                    title="Clear conversation"
                    className="inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Clear</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCommentsItem(null)}
                  aria-label="Close questions panel"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
              {activeChatMessages.length === 0 ? (
                <div className="space-y-4 py-4">
                  <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 px-4 py-3.5 text-sm leading-relaxed text-zinc-800">
                    Ask anything about <span className="font-semibold text-zinc-950">{commentsItem.title}</span> — what is included, pricing, helper verification, or how booking works.
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                      Quick questions
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {QUICK_ASK_SUGGESTIONS.map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          disabled={isSendingChat}
                          onClick={() => sendAskQuestion(suggestion)}
                          className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-left text-xs font-semibold text-zinc-800 transition-colors hover:border-emerald-300 hover:bg-emerald-50/60 hover:text-brand-dark disabled:opacity-50"
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                activeChatMessages.map((turn) => (
                  <div
                    key={turn.id}
                    className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        turn.role === 'user'
                          ? 'rounded-br-md bg-brand-dark text-white'
                          : 'rounded-bl-md border border-zinc-200/80 bg-zinc-100 text-zinc-900'
                      }`}
                    >
                      <p className="whitespace-pre-line">{turn.text}</p>
                    </div>
                    {turn.createdAt && (
                      <span className="mt-1 px-1 text-[11px] text-zinc-400">{turn.createdAt}</span>
                    )}
                  </div>
                ))
              )}

              {isSendingChat && (
                <div className="flex items-start">
                  <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md border border-zinc-200/80 bg-zinc-100 px-4 py-2.5 text-xs font-medium text-zinc-600">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-dark" aria-hidden="true" />
                    <span>Checking details...</span>
                  </div>
                </div>
              )}

              {activeChatError && !isSendingChat && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                  <p className="font-medium">{activeChatError.message}</p>
                  {activeChatError.failedQuestion && (
                    <button
                      type="button"
                      onClick={() => sendAskQuestion(activeChatError.failedQuestion, { appendUserTurn: false })}
                      className="mt-2 inline-flex items-center gap-1 font-bold text-red-900 underline underline-offset-2 hover:text-red-700"
                    >
                      Try again
                    </button>
                  )}
                </div>
              )}

              <div ref={chatMessagesEndRef} />
            </div>

            <form
              onSubmit={handleAskSubmit}
              className="space-y-2.5 border-t border-zinc-200 bg-zinc-50/80 p-4"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={draftQuestion}
                  onChange={(event) => setDraftQuestion(event.target.value)}
                  disabled={isSendingChat}
                  placeholder={`Ask about ${commentsItem.title}...`}
                  className="min-h-[44px] flex-1 rounded-xl border border-zinc-200 bg-white px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-brand-dark focus:outline-none focus:ring-2 focus:ring-emerald-600/20 disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={!draftQuestion.trim() || isSendingChat}
                  aria-label="Send question"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-dark text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isSendingChat ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                <a
                  href={buildWhatsAppQuestionUrl({
                    title: commentsItem.title,
                    parentServiceLabel: commentsItem.parentServiceLabel,
                    question: draftQuestion,
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-semibold text-zinc-600 transition-colors hover:text-brand-dark"
                >
                  <WhatsAppIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span>Continue on WhatsApp</span>
                </a>

                <button
                  type="button"
                  disabled={lockingBookingId === commentsItem.id}
                  onClick={(event) => handleBookOnWhatsApp(commentsItem, event)}
                  className="font-bold text-brand-dark transition-colors hover:text-emerald-800 disabled:opacity-60"
                >
                  {lockingBookingId === commentsItem.id ? 'Locking quote...' : 'Book now →'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
