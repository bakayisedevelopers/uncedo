'use strict';

const { createHash, randomBytes, randomInt } = require('node:crypto');
const { createCategoryPricingEngine } = require('./shared/categoryPricingEngineFactory.cjs');
const {
  isQuestionIncludedForOption,
  normalizeKitItemList,
  normalizeServiceCatalogEntry,
  resolveSelectedServiceOption,
} = require('./serviceMarketplacePricing');
const {
  isQuestionApplicable,
  normalizeAndValidateAnswers,
} = require('./serviceRequestPricing');
const { variationContext } = require('./feedRecommendationEngine');

const WHATSAPP_BOOK_PHONE = '27605239926';
const WEB_FEED_BATCHES_COLLECTION = 'webFeedQuoteBatches';
const WEB_FEED_QUOTE_TTL_MS = 20 * 60 * 1000;
const MAX_VARIATIONS_PER_OPTION = 20;
const LOCK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const NON_VARIATION_QUESTION_IDS = new Set([
  'service_address_target',
  'service_address',
  'timing_preference',
  'scheduled_for_text',
  'travel_distance_km',
  'special_instructions',
  'notes',
  'additional_notes',
  'customer_notes',
]);

const GENERIC_YES_NO_VALUES = new Set(['yes', 'no', 'true', 'false']);

function isValidImageUrl(url = '') {
  const clean = String(url || '').trim();
  if (!clean) return false;
  return /^(https?:\/\/|\/)/i.test(clean);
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

function compactPromptLabel(prompt = '') {
  const clean = String(prompt || '')
    .replace(/\?/g, '')
    .replace(/^(do you want|would you like|please choose|please select|choose|select|what|which)\s+/i, '')
    .trim();
  if (!clean) return 'Option';
  const words = clean.split(/\s+/).slice(0, 4).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function buildVariationHash(structuredAnswers = {}) {
  const entries = Object.entries(structuredAnswers || {})
    .map(([key, value]) => [String(key).trim(), String(value ?? '').trim()])
    .filter(([key, value]) => key && value)
    .sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return '';
  return createHash('sha256')
    .update(JSON.stringify(entries))
    .digest('hex')
    .slice(0, 10);
}

function choiceSatisfiesDependency(choice, currentAnswers = {}) {
  if (!choice?.dependsOn || !choice.dependsOn.questionId) return true;
  const parentValue = currentAnswers?.[choice.dependsOn.questionId];
  const parentValues = Array.isArray(parentValue)
    ? parentValue.map((val) => String(val || '').trim().toLowerCase()).filter(Boolean)
    : [String(parentValue || '').trim().toLowerCase()].filter(Boolean);
  if (!parentValues.length) return false;

  const expectedValues = [
    ...(Array.isArray(choice.dependsOn.optionValues) ? choice.dependsOn.optionValues : []),
    choice.dependsOn.optionValue ?? '',
  ]
    .map((val) => String(val || '').trim().toLowerCase())
    .filter(Boolean);
  if (!expectedValues.length) return true;
  return parentValues.some((val) => expectedValues.includes(val));
}

function isFeedBranchableQuestion(question) {
  if (!question || typeof question !== 'object') return false;
  if (question.enabled === false) return false;
  const id = String(question.id || '').trim().toLowerCase();
  if (!id || NON_VARIATION_QUESTION_IDS.has(id)) return false;
  if (question.includeInFeed === false || question.excludeFromFeedVariations === true) return false;
  if (String(question.answerType || '').trim().toLowerCase() !== 'enum') return false;
  const options = Array.isArray(question.options) ? question.options : [];
  return options.length > 0;
}

function resolveVariationImageUrl({ trail = [], selectedOption = null, service = null } = {}) {
  for (let idx = trail.length - 1; idx >= 0; idx -= 1) {
    const candidate = String(trail[idx]?.imageUrl || '').trim();
    if (isValidImageUrl(candidate)) return candidate;
  }
  const optionImage = String(selectedOption?.imageUrl || selectedOption?.imageUri || '').trim();
  if (isValidImageUrl(optionImage)) return optionImage;

  const serviceImages = Array.isArray(service?.images) ? service.images : [];
  for (const img of serviceImages) {
    const url = String(typeof img === 'string' ? img : (img?.url || img?.imageUrl || '')).trim();
    if (isValidImageUrl(url)) return url;
  }
  return '';
}

function resolveVariationLabels(optionTitle = '', trail = []) {
  const cleanOption = String(optionTitle || '').trim();
  if (!Array.isArray(trail) || trail.length === 0) {
    return { title: cleanOption, variationLabel: '' };
  }

  const labelParts = [];
  for (let idx = 0; idx < trail.length; idx += 1) {
    const step = trail[idx];
    const valueLower = String(step?.value || '').trim().toLowerCase();
    const rawLabel = String(step?.label || step?.value || '').trim();
    const hasLaterStep = idx < trail.length - 1;

    if ((valueLower === 'yes' || valueLower === 'true') && hasLaterStep) {
      continue;
    }

    if (GENERIC_YES_NO_VALUES.has(valueLower)) {
      const topic = compactPromptLabel(step?.prompt || '');
      if (valueLower === 'no' || valueLower === 'false') {
        labelParts.push(`No ${topic}`);
      } else {
        labelParts.push(`${topic}: ${rawLabel}`);
      }
      continue;
    }

    if (rawLabel) {
      labelParts.push(rawLabel);
    }
  }

  const variationLabel = labelParts
    .filter((part) => part && part.toLowerCase() !== cleanOption.toLowerCase())
    .join(' · ');

  const title = variationLabel ? `${cleanOption} · ${variationLabel}` : cleanOption;
  return { title, variationLabel };
}

function resolveVariationFeedCopy({ option = null, service = null, trail = [] } = {}) {
  const { title: fallbackTitle, variationLabel } = resolveVariationLabels(option?.title || service?.label || '', trail);
  const fallbackDescription = String(option?.description || '').trim()
    || String(service?.description || '').trim()
    || `${String(option?.title || service?.label || 'Service').trim()} service available directly on WhatsApp.`;

  let customTitle = '';
  let customDescription = '';
  if (Array.isArray(trail) && trail.length > 0) {
    for (let idx = trail.length - 1; idx >= 0; idx -= 1) {
      const step = trail[idx];
      if (!customTitle && String(step?.feedTitle || '').trim()) {
        customTitle = String(step.feedTitle).trim();
      }
      if (!customDescription && String(step?.feedDescription || '').trim()) {
        customDescription = String(step.feedDescription).trim();
      }
      if (customTitle && customDescription) break;
    }
  }

  const hasTrail = Array.isArray(trail) && trail.length > 0;
  if (!customTitle && !hasTrail && String(option?.feedTitle || '').trim()) {
    customTitle = String(option.feedTitle).trim();
  }
  if (!customDescription && String(option?.feedDescription || '').trim()) {
    customDescription = String(option.feedDescription).trim();
  }

  return {
    title: customTitle || fallbackTitle,
    description: customDescription || fallbackDescription,
    variationLabel,
  };
}

function mergeKitLists(lists = []) {
  const seen = new Set();
  const merged = [];
  for (const list of Array.isArray(lists) ? lists : []) {
    for (const item of normalizeKitItemList(list)) {
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

function resolveVariationRequiredKit({ option = null, service = null, trail = [] } = {}) {
  const toolLists = [service?.requiredTools, option?.requiredTools];
  const consumableLists = [service?.requiredConsumables, option?.requiredConsumables];
  if (Array.isArray(trail)) {
    for (const step of trail) {
      toolLists.push(step?.requiredTools);
      consumableLists.push(step?.requiredConsumables);
    }
  }
  return {
    requiredTools: mergeKitLists(toolLists),
    requiredConsumables: mergeKitLists(consumableLists),
  };
}

function buildAnsweredVariationTrail({
  service = null,
  selectedOption = null,
  structuredAnswers = {},
  branchableOnly = false,
} = {}) {
  const normalizedService = normalizeServiceCatalogEntry(service);
  if (!normalizedService) return [];
  const option = selectedOption
    ? resolveSelectedServiceOption(normalizedService, selectedOption?.id || selectedOption?.title || '') || selectedOption
    : resolveSelectedServiceOption(normalizedService, '');
  const scopedQuestions = collectScopedOptionQuestions(normalizedService, option);
  const validated = normalizeAndValidateAnswers({
    answers: structuredAnswers && typeof structuredAnswers === 'object' && !Array.isArray(structuredAnswers)
      ? structuredAnswers
      : {},
    questions: scopedQuestions,
    strictUnknown: false,
  });
  const questionMap = new Map(scopedQuestions.map((question) => [question.id, question]));
  const trail = [];

  for (const question of scopedQuestions) {
    if (branchableOnly && !isFeedBranchableQuestion(question)) continue;
    if (!isQuestionApplicable(question, validated.answers, questionMap)) continue;
    const rawVal = validated.answers[question.id];
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;
    const rawList = Array.isArray(rawVal) ? rawVal : [rawVal];
    for (const entry of rawList) {
      const valStr = String(entry || '').trim();
      if (!valStr) continue;
      const choice = (Array.isArray(question.options) ? question.options : []).find(
        (opt) => String(opt.value || '').trim().toLowerCase() === valStr.toLowerCase()
          || String(opt.label || '').trim().toLowerCase() === valStr.toLowerCase(),
      );
      if (!choice) continue;
      trail.push({
        questionId: question.id,
        prompt: question.prompt,
        value: choice.value,
        label: choice.label || choice.value,
        feedTitle: String(choice.feedTitle || '').trim(),
        feedDescription: String(choice.feedDescription || '').trim(),
        requiredTools: normalizeKitItemList(choice.requiredTools),
        requiredConsumables: normalizeKitItemList(choice.requiredConsumables),
        imageUrl: isValidImageUrl(choice.imageUrl) ? String(choice.imageUrl).trim() : '',
      });
    }
  }

  return trail;
}

function collectScopedOptionQuestions(service, selectedOption) {
  const questionnaire = service?.questionnaire || { required: [], optional: [] };
  const scoped = [];
  const seenIds = new Set();

  [
    ...(Array.isArray(questionnaire.required) ? questionnaire.required.map((q) => ({ ...q, required: true })) : []),
    ...(Array.isArray(questionnaire.optional) ? questionnaire.optional.map((q) => ({ ...q, required: false })) : []),
  ].forEach((question) => {
    if (!question?.id || seenIds.has(question.id)) return;
    if (!isQuestionIncludedForOption(question, service, selectedOption)) return;
    seenIds.add(question.id);
    scoped.push(question);
  });

  return scoped;
}

function expandServiceOptionVariations({
  service,
  selectedOption,
  optionIndex = 0,
  maxVariations = MAX_VARIATIONS_PER_OPTION,
} = {}) {
  const normalizedService = normalizeServiceCatalogEntry(service);
  if (!normalizedService || normalizedService.active !== true || normalizedService.approved !== true) {
    return [];
  }

  const option = resolveSelectedServiceOption(
    normalizedService,
    selectedOption?.id || selectedOption?.title || '',
  );
  if (!option) return [];

  const fallbackImage = resolveVariationImageUrl({ selectedOption: option, service: normalizedService });
  if (!isValidImageUrl(fallbackImage)) return [];

  const scopedQuestions = collectScopedOptionQuestions(normalizedService, option);
  const questionMap = new Map(scopedQuestions.map((question) => [question.id, question]));
  const branchableQuestions = scopedQuestions.filter(isFeedBranchableQuestion);
  const safeCap = Math.max(1, Math.min(50, Number(maxVariations) || MAX_VARIATIONS_PER_OPTION));

  const leaves = [];
  const maxDepth = Math.max(20, branchableQuestions.length + 2);

  function walk(currentAnswers, trail, visitedIds) {
    if (leaves.length >= safeCap || trail.length > maxDepth) return;

    const nextQuestion = branchableQuestions.find((question) => (
      !visitedIds.has(question.id)
      && !Object.prototype.hasOwnProperty.call(currentAnswers, question.id)
      && isQuestionApplicable(question, currentAnswers, questionMap)
    ));

    if (!nextQuestion) {
      leaves.push({ answers: { ...currentAnswers }, trail: [...trail] });
      return;
    }

    const validChoices = (Array.isArray(nextQuestion.options) ? nextQuestion.options : [])
      .filter((choice) => choiceSatisfiesDependency(choice, currentAnswers));

    if (!validChoices.length) {
      const nextVisited = new Set(visitedIds);
      nextVisited.add(nextQuestion.id);
      walk(currentAnswers, trail, nextVisited);
      return;
    }

    for (const choice of validChoices) {
      if (leaves.length >= safeCap) break;
      const choiceImage = String(choice.imageUrl || choice.imageUri || '').trim();
      const nextVisited = new Set(visitedIds);
      nextVisited.add(nextQuestion.id);
      walk(
        { ...currentAnswers, [nextQuestion.id]: choice.value },
        [
          ...trail,
          {
            questionId: nextQuestion.id,
            prompt: nextQuestion.prompt,
            value: choice.value,
            label: choice.label || choice.value,
            feedTitle: String(choice.feedTitle || '').trim(),
            feedDescription: String(choice.feedDescription || '').trim(),
            requiredTools: normalizeKitItemList(choice.requiredTools),
            requiredConsumables: normalizeKitItemList(choice.requiredConsumables),
            imageUrl: isValidImageUrl(choiceImage) ? choiceImage : '',
          },
        ],
        nextVisited,
      );
    }
  }

  walk({}, [], new Set());

  const baseOptionCardId = `${normalizedService.id}__${option.id}_${optionIndex}`;
  const deduped = [];
  const seenIds = new Set();

  for (const leaf of leaves) {
    const hash = buildVariationHash(leaf.answers);
    const id = hash
      ? `${normalizedService.id}__${option.id}__${hash}`
      : baseOptionCardId;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const imageUrl = resolveVariationImageUrl({
      trail: leaf.trail,
      selectedOption: option,
      service: normalizedService,
    });
    if (!isValidImageUrl(imageUrl)) continue;

    const { title, description, variationLabel } = resolveVariationFeedCopy({
      option,
      service: normalizedService,
      trail: leaf.trail,
    });
    const { requiredTools, requiredConsumables } = resolveVariationRequiredKit({
      option,
      service: normalizedService,
      trail: leaf.trail,
    });
    const answeredQuestions = leaf.trail.map(({ questionId, prompt, value, label }) => ({
      questionId,
      prompt,
      value,
      label,
    }));

    deduped.push({
      id,
      baseOptionCardId,
      variationKey: hash || 'base',
      serviceId: normalizedService.id,
      optionId: option.id,
      optionTitle: option.title,
      title,
      variationLabel,
      parentServiceLabel: normalizedService.label,
      categoryId: normalizedService.categoryId,
      categoryName: formatCategoryLabel(normalizedService.categoryName || normalizedService.categoryId),
      description,
      requiredTools,
      requiredConsumables,
      imageUrl,
      structuredAnswers: leaf.answers,
      answeredQuestions,
    });
  }

  return deduped;
}

function quoteFeedVariation({
  entries = [],
  service,
  selectedOption = null,
  structuredAnswers = {},
  signalContext = {},
  nowMs = Date.now(),
} = {}) {
  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => normalizeServiceCatalogEntry(entry))
    .filter(Boolean);
  const catalogById = new Map(normalizedEntries.map((item) => [item.id, item]));
  const normalizedService = normalizeServiceCatalogEntry(service) || catalogById.get(String(service?.id || '').toLowerCase());
  if (!normalizedService) {
    throw new Error('Selected service was not found.');
  }
  if (!catalogById.has(normalizedService.id)) {
    catalogById.set(normalizedService.id, normalizedService);
  }

  const isPackage = ['bundle', 'package'].includes(String(normalizedService.type || '').toLowerCase());
  const serviceIds = isPackage && Array.isArray(normalizedService.includedServiceIds) && normalizedService.includedServiceIds.length
    ? [...normalizedService.includedServiceIds]
    : [normalizedService.id];

  const engine = createCategoryPricingEngine(normalizedService.categoryId, {
    getCategoryById: () => ({
      id: normalizedService.categoryId,
      label: formatCategoryLabel(normalizedService.categoryName || normalizedService.categoryId),
    }),
    getServiceById: (id) => catalogById.get(String(id || '').trim().toLowerCase()) || null,
  });

  const resolvedSignalContext = {
    ...(signalContext && typeof signalContext === 'object' ? signalContext : {}),
    now: signalContext?.now instanceof Date ? signalContext.now : new Date(nowMs),
  };

  const engineResult = engine({
    serviceIds,
    selectedOptionId: selectedOption?.id || '',
    structuredAnswers: {
      timing_preference: 'now',
      ...(structuredAnswers && typeof structuredAnswers === 'object' ? structuredAnswers : {}),
    },
    signalContext: resolvedSignalContext,
    currency: 'ZAR',
  });

  const subtotal = Math.round(Number(engineResult?.subtotal || 0));
  const travelFee = Math.round(Number(engineResult?.travelFee ?? normalizedService.pricing?.travelFee ?? 35));
  const bookingFee = Math.round(Number(engineResult?.bookingFee || 0));
  const total = Math.round(Number(engineResult?.total ?? (subtotal + travelFee + bookingFee)));
  const demandSupplyMultiplier = Number(engineResult?.schedulePricing?.demandSupplyMultiplier ?? 1);

  return {
    ...engineResult,
    serviceIds,
    selectedPackageId: isPackage ? normalizedService.id : '',
    subtotal,
    travelFee,
    bookingFee,
    total,
    demandSupplyMultiplier,
  };
}

function buildFeedWhatsAppBookingMessage({
  title = '',
  description = '',
  parentServiceLabel = '',
  quotedTotal = 0,
  travelFee = 0,
  lockCode = '',
} = {}) {
  const cleanTitle = String(title || parentServiceLabel || '').replace(/\s+/g, ' ').trim();
  const cleanDescription = String(description || '').replace(/\s+/g, ' ').trim();
  const cleanLock = String(lockCode || '').trim();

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

  const roundedTotal = Math.round(Number(quotedTotal || 0));
  if (roundedTotal > 0) {
    const roundedTravel = Math.round(Number(travelFee || 0));
    const travelSuffix = roundedTravel > 0 ? ` (incl. R${roundedTravel} travel)` : '';
    lines.push(`Website quote: R${roundedTotal}${travelSuffix}`);
  }

  return lines.join('\n');
}

function buildFeedWhatsAppBookingUrl(params = {}, phone = WHATSAPP_BOOK_PHONE) {
  const message = buildFeedWhatsAppBookingMessage(params);
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

function buildLiveServiceFeed({
  entries = [],
  signalContextByCategory = {},
  nowMs = Date.now(),
  maxVariationsPerOption = MAX_VARIATIONS_PER_OPTION,
} = {}) {
  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => normalizeServiceCatalogEntry(entry))
    .filter(Boolean);

  const items = [];
  const seenIds = new Set();

  for (const service of normalizedEntries) {
    if (service.active !== true || service.approved !== true) continue;
    const options = Array.isArray(service.options) ? service.options : [];
    if (!options.length) continue;

    const baseSignal = signalContextByCategory?.[service.categoryId] || {};
    const signalContext = {
      ...baseSignal,
      now: new Date(nowMs),
    };

    for (let optionIndex = 0; optionIndex < options.length; optionIndex += 1) {
      const option = options[optionIndex];
      const variations = expandServiceOptionVariations({
        service,
        selectedOption: option,
        optionIndex,
        maxVariations: maxVariationsPerOption,
      });

      for (const variation of variations) {
        if (seenIds.has(variation.id)) continue;
        seenIds.add(variation.id);

        let quote = null;
        try {
          quote = quoteFeedVariation({
            entries: normalizedEntries,
            service,
            selectedOption: option,
            structuredAnswers: variation.structuredAnswers,
            signalContext,
            nowMs,
          });
        } catch {
          quote = null;
        }

        const total = Number(quote?.total);
        const fallbackBase = Number(option?.price ?? service.pricing?.basePrice ?? 0);
        const travelFee = Number.isFinite(Number(quote?.travelFee))
          ? Math.round(Number(quote.travelFee))
          : Math.round(Number(service.pricing?.travelFee ?? 35));
        const bookingFee = Number.isFinite(Number(quote?.bookingFee))
          ? Math.round(Number(quote.bookingFee))
          : 0;
        const priceValue = Number.isFinite(total) && total > 0
          ? Math.round(total)
          : (Number.isFinite(fallbackBase) && fallbackBase > 0 ? Math.round(fallbackBase + travelFee) : 0);
        const priceLabel = priceValue > 0 ? `R${priceValue}` : 'Quote in WhatsApp';

        items.push({
          ...variation,
          serviceIds: quote?.serviceIds || [variation.serviceId],
          selectedPackageId: quote?.selectedPackageId || '',
          priceValue,
          priceLabel,
          subtotal: Math.round(Number(quote?.subtotal ?? Math.max(0, priceValue - travelFee - bookingFee))),
          travelFee,
          bookingFee,
          demandSupplyMultiplier: Number(quote?.demandSupplyMultiplier ?? 1),
          schedulePricing: quote?.schedulePricing || null,
          whatsappUrl: buildFeedWhatsAppBookingUrl({
            title: variation.title,
            description: variation.description,
            parentServiceLabel: variation.parentServiceLabel,
            quotedTotal: priceValue,
            travelFee,
          }),
        });
      }
    }
  }

  return items.sort((left, right) => {
    const titleCompare = left.title.localeCompare(right.title);
    if (titleCompare !== 0) return titleCompare;
    return left.categoryName.localeCompare(right.categoryName);
  });
}

function generateWebFeedLockCode() {
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += LOCK_CODE_ALPHABET[randomInt(0, LOCK_CODE_ALPHABET.length)];
  }
  return `UNC-${suffix}`;
}

function extractWebFeedQuoteRef(text = '') {
  const raw = String(text || '');
  const wfqMatch = raw.match(/\b(wfq_[a-z0-9]{6,24}_[a-z0-9]{6,24})\b/i);
  if (wfqMatch?.[1]) {
    return wfqMatch[1].toLowerCase();
  }
  const bracketed = raw.match(/[\[(]?\b(?:Ref|Reference(?:\s+(?:code|number))?)\s*[:#-]?\s*(UNC-[A-Z0-9]{4,12})\b[\])]?/i);
  if (bracketed?.[1]) {
    return bracketed[1].toUpperCase();
  }
  const standalone = raw.match(/\b(UNC-[A-Z0-9]{6})\b/i);
  return standalone?.[1] ? standalone[1].toUpperCase() : '';
}

function buildCompactBatchVariationKey(item = {}) {
  return createHash('sha256')
    .update(String(item.id || ''))
    .digest('hex')
    .slice(0, 10);
}

async function persistWebFeedQuoteBatch({
  db,
  items = [],
  signalContextByCategory = {},
  nowMs = Date.now(),
  ttlMs = WEB_FEED_QUOTE_TTL_MS,
} = {}) {
  if (!db || typeof db.collection !== 'function' || !Array.isArray(items) || !items.length) {
    return { batchId: '', items };
  }

  const batchId = randomBytes(4).toString('hex');
  const expiresAtMs = nowMs + Math.max(60_000, Number(ttlMs || WEB_FEED_QUOTE_TTL_MS));
  const variationsByKey = {};

  for (const item of items) {
    const varKey = buildCompactBatchVariationKey(item);
    const mlVariation = variationContext(item);
    variationsByKey[varKey] = {
      id: item.id,
      catalogVariationKey: mlVariation.variationKey || '',
      choiceTokens: mlVariation.choiceTokens,
      categoryId: item.categoryId,
      serviceId: item.serviceId,
      serviceIds: Array.isArray(item.serviceIds) ? item.serviceIds : [item.serviceId],
      selectedPackageId: item.selectedPackageId || '',
      selectedOptionId: item.optionId,
      selectedOptionTitle: item.optionTitle,
      title: String(item.title || '').trim(),
      description: String(item.description || '').trim(),
      structuredAnswers: item.structuredAnswers || {},
      total: Number(item.priceValue || 0),
      travelFee: Number(item.travelFee || 0),
      bookingFee: Number(item.bookingFee || 0),
    };
  }

  const normalizedSignals = {};
  Object.entries(signalContextByCategory || {}).forEach(([catId, ctx]) => {
    if (!ctx || typeof ctx !== 'object') return;
    normalizedSignals[catId] = {
      nowMs,
      ...(Number.isFinite(Number(ctx.demand)) ? { demand: Number(ctx.demand), activeRequests: Number(ctx.demand) } : {}),
      ...(Number.isFinite(Number(ctx.supply)) ? { supply: Number(ctx.supply), onlineHelpers: Number(ctx.supply) } : {}),
    };
  });

  await db.collection(WEB_FEED_BATCHES_COLLECTION).doc(batchId).set({
    batchId,
    createdAtMs: nowMs,
    expiresAtMs,
    signalContextByCategory: normalizedSignals,
    variationsByKey,
  });

  const updatedItems = items.map((item) => {
    const varKey = buildCompactBatchVariationKey(item);
    const quoteLockRef = `wfq_${batchId}_${varKey}`;
    return {
      ...item,
      quoteLockRef,
      whatsappUrl: buildFeedWhatsAppBookingUrl({
        title: item.title,
        description: item.description,
        parentServiceLabel: item.parentServiceLabel,
        quotedTotal: item.priceValue,
        travelFee: item.travelFee,
        lockCode: quoteLockRef,
      }),
    };
  });

  return {
    batchId,
    expiresAtMs,
    items: updatedItems,
  };
}

async function resolveWebFeedQuoteLock({ db, text = '', nowMs = Date.now() } = {}) {
  const ref = extractWebFeedQuoteRef(text);
  if (!ref || !db || typeof db.collection !== 'function') return null;

  const wfqMatch = ref.match(/^wfq_([a-z0-9]+)_([a-z0-9]+)$/i);
  if (!wfqMatch) return null;
  const [, batchId, variationKey] = wfqMatch;

  try {
    const snap = await db.collection(WEB_FEED_BATCHES_COLLECTION).doc(batchId).get();
    if (!snap?.exists) return null;
    const batch = snap.data() || {};
    const entry = batch.variationsByKey?.[variationKey];
    if (!entry) return null;

    const expiresAtMs = Number(batch.expiresAtMs || 0);
    const isFresh = expiresAtMs > nowMs;
    const rawCategorySignals = batch.signalContextByCategory?.[entry.categoryId] || null;
    const lockedSignalContext = isFresh && rawCategorySignals
      ? {
          now: new Date(Number(rawCategorySignals.nowMs || batch.createdAtMs || nowMs)),
          ...(Number.isFinite(Number(rawCategorySignals.demand))
            ? { demand: Number(rawCategorySignals.demand), activeRequests: Number(rawCategorySignals.demand) }
            : {}),
          ...(Number.isFinite(Number(rawCategorySignals.supply))
            ? { supply: Number(rawCategorySignals.supply), onlineHelpers: Number(rawCategorySignals.supply) }
            : {}),
        }
      : null;

    return {
      lockCode: ref,
      fullRef: ref,
      batchId,
      variationKey,
      catalogVariationKey: String(entry.catalogVariationKey || '').trim().toLowerCase(),
      choiceTokens: Array.isArray(entry.choiceTokens) ? entry.choiceTokens.slice(0, 12) : [],
      serviceId: String(entry.serviceId || '').trim().toLowerCase(),
      serviceIds: Array.isArray(entry.serviceIds) ? entry.serviceIds : [entry.serviceId].filter(Boolean),
      selectedPackageId: String(entry.selectedPackageId || '').trim().toLowerCase(),
      selectedOptionId: String(entry.selectedOptionId || '').trim().toLowerCase(),
      selectedOptionTitle: String(entry.selectedOptionTitle || '').trim(),
      title: String(entry.title || entry.selectedOptionTitle || '').trim(),
      description: String(entry.description || '').trim(),
      categoryId: String(entry.categoryId || '').trim().toLowerCase(),
      structuredAnswers: entry.structuredAnswers && typeof entry.structuredAnswers === 'object'
        ? { ...entry.structuredAnswers }
        : {},
      quotedTotal: Number(entry.total || 0),
      travelFee: Number(entry.travelFee || 0),
      bookingFee: Number(entry.bookingFee || 0),
      expiresAtMs,
      locked: isFresh,
      expired: !isFresh,
      lockedSignalContext,
    };
  } catch {
    return null;
  }
}

function validateAndQuoteWebFeedSelection({
  entries = [],
  serviceId = '',
  selectedOptionId = '',
  structuredAnswers = {},
  signalContext = {},
  nowMs = Date.now(),
} = {}) {
  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => normalizeServiceCatalogEntry(entry))
    .filter(Boolean);
  const cleanServiceId = String(serviceId || '').trim().toLowerCase();
  const service = normalizedEntries.find((entry) => entry.id === cleanServiceId);
  if (!service || service.active !== true || service.approved !== true) {
    const error = new Error('Selected service is unavailable.');
    error.code = 'service-unavailable';
    throw error;
  }

  const options = Array.isArray(service.options) ? service.options : [];
  const selectedOption = options.length
    ? resolveSelectedServiceOption(service, selectedOptionId)
    : null;
  if (options.length && !selectedOption) {
    const error = new Error('Selected service option was not found.');
    error.code = 'invalid-service-option';
    throw error;
  }

  const scopedQuestions = collectScopedOptionQuestions(service, selectedOption);
  const validated = normalizeAndValidateAnswers({
    answers: structuredAnswers && typeof structuredAnswers === 'object' ? structuredAnswers : {},
    questions: scopedQuestions,
    strictUnknown: false,
  });

  const cleanBranchAnswers = {};
  const trail = [];
  const questionMap = new Map(scopedQuestions.map((question) => [question.id, question]));

  for (const question of scopedQuestions) {
    if (!isFeedBranchableQuestion(question)) continue;
    if (!isQuestionApplicable(question, validated.answers, questionMap)) continue;
    const rawVal = validated.answers[question.id];
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;

    const valStr = Array.isArray(rawVal) ? String(rawVal[0] || '') : String(rawVal);
    if (!valStr) continue;
    const choice = (Array.isArray(question.options) ? question.options : []).find(
      (opt) => String(opt.value || '').trim().toLowerCase() === valStr.trim().toLowerCase(),
    );
    if (!choice) continue;

    cleanBranchAnswers[question.id] = choice.value;
    trail.push({
      questionId: question.id,
      prompt: question.prompt,
      value: choice.value,
      label: choice.label || choice.value,
      feedTitle: String(choice.feedTitle || '').trim(),
      feedDescription: String(choice.feedDescription || '').trim(),
      requiredTools: normalizeKitItemList(choice.requiredTools),
      requiredConsumables: normalizeKitItemList(choice.requiredConsumables),
      imageUrl: isValidImageUrl(choice.imageUrl) ? String(choice.imageUrl).trim() : '',
    });
  }

  const { title, description, variationLabel } = resolveVariationFeedCopy({
    option: selectedOption || { title: service.label },
    service,
    trail,
  });
  const { requiredTools, requiredConsumables } = resolveVariationRequiredKit({
    option: selectedOption || null,
    service,
    trail,
  });
  const answeredQuestions = trail.map(({ questionId, prompt, value, label }) => ({
    questionId,
    prompt,
    value,
    label,
  }));

  const quote = quoteFeedVariation({
    entries: normalizedEntries,
    service,
    selectedOption,
    structuredAnswers: cleanBranchAnswers,
    signalContext,
    nowMs,
  });

  const variationKey = buildVariationHash(cleanBranchAnswers) || 'base';

  return {
    service,
    selectedOption,
    variationKey,
    title,
    description,
    variationLabel,
    requiredTools,
    requiredConsumables,
    structuredAnswers: cleanBranchAnswers,
    answeredQuestions,
    quote,
  };
}

function resolveBranchVariationContextFromAnswers({
  entries = [],
  service = null,
  serviceId = '',
  selectedOption = null,
  selectedOptionId = '',
  structuredAnswers = {},
} = {}) {
  const cleanAnswersInput = structuredAnswers && typeof structuredAnswers === 'object' && !Array.isArray(structuredAnswers)
    ? structuredAnswers
    : {};
  if (!Object.keys(cleanAnswersInput).length) return { variationKey: '', answeredQuestions: [] };

  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry) => normalizeServiceCatalogEntry(entry))
    .filter(Boolean);
  const cleanServiceId = String(service?.id || serviceId || '').trim().toLowerCase();
  const targetService = normalizeServiceCatalogEntry(service)
    || normalizedEntries.find((entry) => entry.id === cleanServiceId);
  if (!targetService) return { variationKey: '', answeredQuestions: [] };

  const option = selectedOption
    || resolveSelectedServiceOption(targetService, selectedOptionId || '')
    || null;
  const scopedQuestions = collectScopedOptionQuestions(targetService, option);
  if (!scopedQuestions.length) return { variationKey: '', answeredQuestions: [] };

  let validatedAnswers = cleanAnswersInput;
  try {
    validatedAnswers = normalizeAndValidateAnswers({
      answers: cleanAnswersInput,
      questions: scopedQuestions,
      strictUnknown: false,
    }).answers;
  } catch {
    validatedAnswers = cleanAnswersInput;
  }

  const questionMap = new Map(scopedQuestions.map((question) => [question.id, question]));
  const cleanBranchAnswers = {};
  const answeredQuestions = [];
  for (const question of scopedQuestions) {
    if (!isFeedBranchableQuestion(question)) continue;
    if (!isQuestionApplicable(question, validatedAnswers, questionMap)) continue;
    const rawVal = validatedAnswers[question.id];
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;
    const valStr = Array.isArray(rawVal) ? String(rawVal[0] || '') : String(rawVal);
    if (!valStr) continue;
    const choice = (Array.isArray(question.options) ? question.options : []).find(
      (opt) => String(opt.value || '').trim().toLowerCase() === valStr.trim().toLowerCase(),
    );
    if (!choice) continue;
    cleanBranchAnswers[question.id] = choice.value;
    answeredQuestions.push({ questionId: question.id, value: String(choice.value) });
  }

  return { variationKey: buildVariationHash(cleanBranchAnswers) || '', answeredQuestions };
}

function resolveBranchVariationKeyFromAnswers(options = {}) {
  return resolveBranchVariationContextFromAnswers(options).variationKey;
}

function webLockMatchesBookingSelection({
  lock = null,
  serviceId = '',
  selectedOptionId = '',
  answers = {},
  now = Date.now(),
} = {}) {
  if (!lock || typeof lock !== 'object') {
    return { matched: false, reason: 'missing' };
  }

  const expiresAtMs = Number(lock.expiresAtMs || 0);
  if (expiresAtMs > 0 && Number(now) > expiresAtMs) {
    return { matched: false, reason: 'expired' };
  }

  const lockServiceId = String(lock.serviceId || '').trim().toLowerCase();
  const reqServiceId = String(serviceId || '').trim().toLowerCase();
  if (!lockServiceId || lockServiceId !== reqServiceId) {
    return { matched: false, reason: 'mismatch' };
  }

  const lockOptionId = String(lock.selectedOptionId || '').trim().toLowerCase();
  const reqOptionId = String(selectedOptionId || '').trim().toLowerCase();
  if (lockOptionId && reqOptionId && lockOptionId !== reqOptionId) {
    return { matched: false, reason: 'mismatch' };
  }

  const timingPref = String(answers?.timing_preference || '').trim().toLowerCase();
  if (timingPref === 'later') {
    return { matched: false, reason: 'scheduled-later' };
  }

  const lockedAnswers = lock.structuredAnswers && typeof lock.structuredAnswers === 'object'
    ? lock.structuredAnswers
    : {};
  for (const [key, lockedVal] of Object.entries(lockedAnswers)) {
    if (Object.prototype.hasOwnProperty.call(answers || {}, key)) {
      const actualStr = String(answers[key] ?? '').trim().toLowerCase();
      const lockedStr = String(lockedVal ?? '').trim().toLowerCase();
      if (actualStr && actualStr !== lockedStr) {
        return { matched: false, reason: 'answers-changed' };
      }
    }
  }

  return { matched: true, reason: 'locked' };
}

module.exports = {
  MAX_VARIATIONS_PER_OPTION,
  NON_VARIATION_QUESTION_IDS,
  WEB_FEED_BATCHES_COLLECTION,
  WEB_FEED_QUOTE_TTL_MS,
  buildCompactBatchVariationKey,
  buildAnsweredVariationTrail,
  buildFeedWhatsAppBookingMessage,
  buildFeedWhatsAppBookingUrl,
  buildLiveServiceFeed,
  expandServiceOptionVariations,
  extractWebFeedQuoteRef,
  generateWebFeedLockCode,
  isFeedBranchableQuestion,
  persistWebFeedQuoteBatch,
  quoteFeedVariation,
  resolveBranchVariationKeyFromAnswers,
  resolveBranchVariationContextFromAnswers,
  resolveVariationFeedCopy,
  resolveVariationImageUrl,
  resolveVariationLabels,
  resolveVariationRequiredKit,
  resolveWebFeedQuoteLock,
  validateAndQuoteWebFeedSelection,
  webLockMatchesBookingSelection,
};
