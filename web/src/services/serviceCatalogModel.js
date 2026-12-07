export const WHATSAPP_BOOK_PHONE = '27605239926';
export const LIKED_SERVICES_STORAGE_KEY = 'uncedo_web_liked_service_options_v1';
export const SERVICE_NOTES_STORAGE_KEY = 'uncedo_web_service_notes_v1';
export const SERVICE_AI_CHATS_STORAGE_KEY = 'uncedo_web_service_ai_chats_v1';
export const DEVICE_ML_PROFILE_STORAGE_KEY = 'uncedo_web_device_ml_profile_v1';

export function normalizeItemStats(rawStats = null) {
  const source = rawStats && typeof rawStats === 'object' ? rawStats : {};
  return {
    likes: Math.max(0, Math.round(Number(source.likes ?? source.likesCount ?? 0) || 0)),
    shares: Math.max(0, Math.round(Number(source.shares ?? source.sharesCount ?? 0) || 0)),
    asks: Math.max(0, Math.round(Number(source.asks ?? source.asksCount ?? 0) || 0)),
    bookings: Math.max(0, Math.round(Number(source.bookings ?? source.bookingsCount ?? 0) || 0)),
  };
}

export function formatCompactStatCount(value = 0) {
  const num = Math.max(0, Math.round(Number(value) || 0));
  if (num < 1000) return String(num);
  if (num < 1000000) {
    return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1).replace(/\.0$/, '')}K`;
  }
  return `${(num / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
}

function formatAnsweredQuestionsSummary(item = null) {
  const answers = Array.isArray(item?.answeredQuestions) ? item.answeredQuestions : [];
  if (answers.length) {
    return answers
      .map((entry) => {
        const prompt = String(entry?.prompt || entry?.questionId || '').trim();
        const label = String(entry?.label || entry?.value || '').trim();
        if (!label) return '';
        return prompt ? `${prompt}: ${label}` : label;
      })
      .filter(Boolean)
      .join(' · ');
  }
  return String(item?.variationLabel || '').trim();
}

export function buildAskAiRequestPayload({ item = null, message = '', history = [] } = {}) {
  const cleanHistory = (Array.isArray(history) ? history : [])
    .map((turn) => {
      if (!turn || typeof turn !== 'object') return null;
      const text = String(turn.text || '').trim();
      if (!text) return null;
      return {
        role: turn.role === 'assistant' ? 'assistant' : 'user',
        text: text.slice(0, 600),
      };
    })
    .filter(Boolean)
    .slice(-10);

  return {
    serviceId: String(item?.serviceId || '').trim(),
    optionId: String(item?.optionId || '').trim(),
    variationKey: String(item?.variationKey || '').trim(),
    feedItemId: String(item?.id || '').trim(),
    optionTitle: String(item?.title || item?.optionTitle || '').trim(),
    variationSummary: formatAnsweredQuestionsSummary(item).slice(0, 400),
    categoryName: String(item?.categoryName || '').trim(),
    priceLabel: String(item?.priceLabel || '').trim(),
    message: String(message || '').trim().slice(0, 1000),
    history: cleanHistory,
  };
}

function formatCategoryLabel(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean) return 'General';
  if (/[A-Z\s]/.test(clean) && !clean.includes('_')) return clean;
  return clean
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function isValidImageUrl(url = '') {
  const clean = String(url || '').trim();
  if (!clean) return false;
  return /^(https?:\/\/|\/)/i.test(clean);
}

export function buildWhatsAppOptionBookingUrl({
  title = '',
  description = '',
  parentServiceLabel = '',
  priceLabel = '',
  travelFee = 0,
  lockCode = '',
  quoteLockRef = '',
} = {}) {
  const cleanTitle = String(title || parentServiceLabel || '').replace(/\s+/g, ' ').trim();
  const cleanDescription = String(description || '').replace(/\s+/g, ' ').trim();
  const cleanLock = String(lockCode || quoteLockRef || '').trim();
  const intro = cleanLock
    ? `Hi Uncedo, I found this service on your website and would like to book it (Ref: ${cleanLock}):`
    : 'Hi Uncedo, I found this service on your website and would like to book it:';
  const lines = [intro];

  if (cleanTitle) {
    lines.push(cleanTitle);
  }
  if (cleanDescription) {
    lines.push(cleanDescription);
  }

  if (priceLabel && /^R\d+/i.test(String(priceLabel).trim())) {
    const roundedTravel = Math.round(Number(travelFee || 0));
    const travelSuffix = roundedTravel > 0 ? ` (incl. R${roundedTravel} travel)` : '';
    lines.push(`Website quote: ${String(priceLabel).trim()}${travelSuffix}`);
  }

  return `https://wa.me/${WHATSAPP_BOOK_PHONE}?text=${encodeURIComponent(lines.join('\n'))}`;
}

export function buildWhatsAppQuestionUrl({
  title = '',
  parentServiceLabel = '',
  question = '',
} = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanParent = String(parentServiceLabel || '').trim();
  const cleanQuestion = String(question || '').trim();
  const includeParent = cleanParent && cleanParent.toLowerCase() !== cleanTitle.toLowerCase();
  const servicePhrase = includeParent ? `${cleanTitle} (${cleanParent})` : cleanTitle;
  const prefix = servicePhrase
    ? `Hi Uncedo, I have a question about ${servicePhrase}:`
    : 'Hi Uncedo, I have a question about a service:';
  const message = cleanQuestion ? `${prefix} ${cleanQuestion}` : prefix;
  return `https://wa.me/${WHATSAPP_BOOK_PHONE}?text=${encodeURIComponent(message)}`;
}

export function buildShareServiceUrl(origin = '', serviceOptionId = '', basePath = '/share') {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const cleanId = String(serviceOptionId || '').trim();
  const normalizedBase = String(basePath || '/share').replace(/\/+$/, '');
  if (normalizedBase === '/services') {
    const path = cleanId
      ? `/share?service=${encodeURIComponent(cleanId)}&from=services`
      : '/services';
    return cleanOrigin ? `${cleanOrigin}${path}` : path;
  }
  if (normalizedBase === '/share' || normalizedBase === '') {
    const path = cleanId
      ? `/share?service=${encodeURIComponent(cleanId)}`
      : '/';
    return cleanOrigin ? `${cleanOrigin}${path}` : path;
  }
  const path = cleanId
    ? `${normalizedBase}/?service=${encodeURIComponent(cleanId)}`
    : normalizedBase || '/';
  return cleanOrigin ? `${cleanOrigin}${path}` : path;
}

export function findMatchingServiceOptionId(items = [], requestedId = '') {
  const cleanRequested = String(requestedId || '').trim();
  if (!cleanRequested || !Array.isArray(items) || !items.length) return '';

  const exact = items.find((entry) => entry?.id === cleanRequested);
  if (exact) return exact.id;

  const baseMatch = items.find((entry) => entry?.baseOptionCardId === cleanRequested);
  if (baseMatch) return baseMatch.id;

  const normalizedReq = cleanRequested.toLowerCase();
  const optionPrefixMatch = items.find((entry) => {
    const svc = String(entry?.serviceId || '').trim().toLowerCase();
    const opt = String(entry?.optionId || '').trim().toLowerCase();
    return Boolean(svc && opt && normalizedReq.startsWith(`${svc}__${opt}`));
  });
  return optionPrefixMatch ? optionPrefixMatch.id : '';
}

export function shuffleServiceOptions(items = [], { priorityId = '', excludeFirstId = '' } = {}) {
  const list = Array.isArray(items) ? [...items] : [];
  for (let idx = list.length - 1; idx > 0; idx -= 1) {
    const swapIdx = Math.floor(Math.random() * (idx + 1));
    [list[idx], list[swapIdx]] = [list[swapIdx], list[idx]];
  }

  const matchedPriorityId = findMatchingServiceOptionId(list, priorityId);
  if (matchedPriorityId) {
    const targetIdx = list.findIndex((entry) => entry?.id === matchedPriorityId);
    if (targetIdx > 0) {
      const [match] = list.splice(targetIdx, 1);
      list.unshift(match);
      return list;
    }
  }

  const cleanExclude = String(excludeFirstId || '').trim();
  if (cleanExclude && list.length > 1 && list[0]?.id === cleanExclude) {
    const swapIdx = 1 + Math.floor(Math.random() * (list.length - 1));
    [list[0], list[swapIdx]] = [list[swapIdx], list[0]];
  }

  return list;
}

export function formatOptionPriceLabel(priceValue, pricingMode = '') {
  const numeric = Number(priceValue);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 'Quote in WhatsApp';
  }
  const rounded = Math.round(numeric);
  const mode = String(pricingMode || '').trim().toLowerCase();
  if (mode === 'fixed') {
    return `R${rounded}`;
  }
  return `From R${rounded}`;
}

export function extractPicturedServiceOptions(catalogEntries = []) {
  const items = [];
  const seenKeys = new Set();

  (Array.isArray(catalogEntries) ? catalogEntries : []).forEach((entry) => {
    if (!entry || entry.active === false || entry.approved === false) return;

    const serviceId = String(entry.id || entry.serviceId || entry.catalogId || '').trim();
    if (!serviceId) return;

    const parentServiceLabel = String(entry.label || entry.serviceName || serviceId).trim();
    const categoryId = String(entry.categoryId || '').trim().toLowerCase() || 'general';
    const categoryName = formatCategoryLabel(entry.categoryName || categoryId);
    const pricingMode = String(entry.pricing?.pricingMode || '').trim().toLowerCase();
    const rawTravel = Number(entry.pricing?.travelFee);
    const travelFee = Number.isFinite(rawTravel) && rawTravel >= 0 ? Math.round(rawTravel) : 35;
    const options = Array.isArray(entry.options) ? entry.options : [];

    options.forEach((option, index) => {
      if (!option || typeof option !== 'object') return;
      const imageUrl = String(option.imageUrl || option.imageUri || '').trim();
      if (!isValidImageUrl(imageUrl)) return;

      const title = String(option.title || option.label || '').trim();
      if (!title) return;

      const optionId = String(option.id || `option_${index + 1}`).trim().toLowerCase();
      const uniqueKey = `${serviceId}::${optionId}::${title.toLowerCase()}`;
      if (seenKeys.has(uniqueKey)) return;
      seenKeys.add(uniqueKey);

      const feedTitle = String(option.feedTitle || '').trim() || title;
      const rawPrice = Number(option.price ?? option.priceAdder ?? entry.pricing?.basePrice ?? 0);
      const priceValue = Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice + travelFee) : 0;
      const priceLabel = formatOptionPriceLabel(priceValue, pricingMode);
      const description =
        String(option.feedDescription || '').trim()
        || String(option.description || '').trim()
        || String(entry.description || '').trim()
        || `${title} service available directly on WhatsApp.`;
      const baseCardId = `${serviceId}__${optionId}_${index}`;

      items.push({
        id: baseCardId,
        baseOptionCardId: baseCardId,
        variationKey: 'base',
        serviceId,
        optionId,
        optionTitle: title,
        title: feedTitle,
        variationLabel: '',
        answeredQuestions: [],
        structuredAnswers: {},
        parentServiceLabel,
        categoryId,
        categoryName,
        description,
        priceValue,
        travelFee,
        priceLabel,
        cardPaymentEnabled: entry.cardPaymentEnabled !== false,
        imageUrl,
        stats: normalizeItemStats(option.stats),
        whatsappUrl: buildWhatsAppOptionBookingUrl({
          title: feedTitle,
          description,
          parentServiceLabel,
          priceLabel,
          travelFee,
        }),
      });
    });
  });

  return items.sort((left, right) => {
    const titleCompare = left.title.localeCompare(right.title);
    if (titleCompare !== 0) return titleCompare;
    return left.categoryName.localeCompare(right.categoryName);
  });
}

export function buildCatalogCategories(items = []) {
  const counts = new Map();
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (!item?.categoryId) return;
    const prev = counts.get(item.categoryId);
    if (prev) {
      prev.count += 1;
    } else {
      counts.set(item.categoryId, {
        id: item.categoryId,
        label: item.categoryName || formatCategoryLabel(item.categoryId),
        count: 1,
      });
    }
  });
  return Array.from(counts.values()).sort((a, b) => a.label.localeCompare(b.label));
}

export function filterBrowseServiceOptions(
  items = [],
  { searchQuery = '', categoryId = 'all', likedIds = new Set(), onlyLiked = false } = {},
) {
  const normalizedQuery = String(searchQuery || '').trim().toLowerCase();
  const normalizedCat = String(categoryId || 'all').trim().toLowerCase();

  return (Array.isArray(items) ? items : []).filter((item) => {
    if (onlyLiked && !likedIds.has(item.id)) {
      return false;
    }
    if (normalizedCat && normalizedCat !== 'all' && normalizedCat !== 'liked') {
      if (String(item.categoryId || '').toLowerCase() !== normalizedCat) {
        return false;
      }
    }
    if (!normalizedQuery) return true;

    const answersText = (Array.isArray(item.answeredQuestions) ? item.answeredQuestions : [])
      .map((answer) => `${answer?.prompt || ''} ${answer?.label || ''} ${answer?.value || ''}`)
      .join(' ');

    const haystack = [
      item.title,
      item.optionTitle,
      item.variationLabel,
      answersText,
      item.parentServiceLabel,
      item.categoryName,
      item.description,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}
