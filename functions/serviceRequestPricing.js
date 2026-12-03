'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createCategoryPricingEngine } = require('./shared/categoryPricingEngineFactory.cjs');
const {
  isQuestionIncludedForOption,
  normalizeServiceCatalogEntry,
  resolveSelectedServiceOption,
} = require('./serviceMarketplacePricing');

const PRICING_CONTROL_ANSWER_IDS = new Set([
  'travel_distance_km',
  'timing_preference',
  'scheduled_for_text',
]);

function normalizeAnswer(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  return value == null ? '' : value;
}

function hasAnswer(value) {
  if (Array.isArray(value)) return value.length > 0;
  return String(value == null ? '' : value).trim().length > 0;
}

function getServiceQuestionnaire(service) {
  const questionnaire = service?.questionnaire || {};
  return {
    required: Array.isArray(questionnaire.required) ? questionnaire.required : [],
    optional: Array.isArray(questionnaire.optional) ? questionnaire.optional : [],
  };
}

function getQuestionnaireForSelection({ services = [], selectedPackageId = '', selectedOptionId = '' }) {
  const selected = new Map();
  const addQuestions = (service, required) => {
    const selectedOption = resolveSelectedServiceOption(service, selectedOptionId);
    const questionnaire = getServiceQuestionnaire(service);
    const questions = required ? questionnaire.required : questionnaire.optional;
    questions.forEach((question) => {
      if (!question?.id || selected.has(question.id)) return;
      if (!isQuestionIncludedForOption(question, service, selectedOption)) return;
      selected.set(question.id, { ...question, required });
    });
  };

  const packageService = services.find((service) => service.id === selectedPackageId);
  if (packageService) {
    addQuestions(packageService, true);
    addQuestions(packageService, false);
  }
  services
    .filter((service) => service.id !== selectedPackageId)
    .forEach((service) => {
      addQuestions(service, true);
      addQuestions(service, false);
    });

  return [...selected.values()];
}

function isQuestionApplicable(question, normalizedAnswers = {}, questionsOrMap = null, visited = new Set()) {
  const questionId = String(question?.id || '').trim();
  if (questionId) {
    if (visited.has(questionId)) return true;
  }
  const rule = question?.dependencyRule;
  const legacy = question?.dependsOn;
  const depQuestionId = String(rule?.dependsOnQuestionId || legacy?.questionId || '').trim();
  const depOptionValues = [...new Set([
    ...(Array.isArray(rule?.dependsOnOptionValues) ? rule.dependsOnOptionValues : []),
    ...(Array.isArray(legacy?.optionValues) ? legacy.optionValues : []),
    rule?.dependsOnOptionValue ?? legacy?.optionValue ?? '',
  ].map((val) => String(val || '').trim().toLowerCase()).filter(Boolean))];
  if (!depQuestionId) return true;

  const questionMap = questionsOrMap instanceof Map
    ? questionsOrMap
    : Array.isArray(questionsOrMap)
      ? new Map(questionsOrMap.map((item) => [String(item?.id || '').trim(), item]))
      : null;

  if (questionMap) {
    const parentQuestion = questionMap.get(depQuestionId);
    if (!parentQuestion) return false;
    const nextVisited = new Set(visited);
    if (questionId) nextVisited.add(questionId);
    if (!isQuestionApplicable(parentQuestion, normalizedAnswers, questionMap, nextVisited)) {
      return false;
    }
  }

  const parentValue = normalizedAnswers?.[depQuestionId];
  if (!hasAnswer(parentValue)) return false;
  const expectedSet = new Set(depOptionValues.length ? depOptionValues : ['']);
  const actualValues = Array.isArray(parentValue)
    ? parentValue.map((v) => String(v || '').trim().toLowerCase())
    : [String(parentValue || '').trim().toLowerCase()];
  return actualValues.some((val) => expectedSet.has(val));
}

function normalizeAndValidateAnswers({ answers = {}, questions = [], strictUnknown = true } = {}) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new Error('Service answers must be an object.');
  }
  const questionMap = new Map(questions.map((question) => [question.id, question]));
  const normalized = {};

  Object.entries(answers).forEach(([rawQuestionId, rawValue]) => {
    const questionId = String(rawQuestionId || '').trim();
    if (!questionId) return;
    if (questionId === 'travel_distance_km') {
      const distance = Number(rawValue);
      if (!Number.isFinite(distance) || distance < 0 || distance > 500) {
        throw new Error('Travel distance is invalid.');
      }
      normalized[questionId] = distance;
      return;
    }
    const question = questionMap.get(questionId);
    if (!question) {
      if (PRICING_CONTROL_ANSWER_IDS.has(questionId)) {
        normalized[questionId] = normalizeAnswer(rawValue);
        return;
      }
      if (strictUnknown) throw new Error(`Unknown service answer field: ${questionId}.`);
      return;
    }

    const answer = normalizeAnswer(rawValue);
    if (String(question.answerType || '').toLowerCase() === 'enum') {
      const options = Array.isArray(question.options) ? question.options : [];
      const rawValues = Array.isArray(answer) ? answer : [answer];
      const canonicalValues = rawValues.map((value) => {
        const option = options.find((candidate) => String(candidate.value || '').toLowerCase() === String(value || '').toLowerCase());
        if (!option) throw new Error(`Invalid option for ${questionId}.`);
        return option.value;
      });
      normalized[questionId] = Array.isArray(answer) ? canonicalValues : canonicalValues[0];
      return;
    }

    if (typeof answer === 'object' && answer !== null && !Array.isArray(answer)) {
      throw new Error(`Invalid answer format for ${questionId}.`);
    }
    normalized[questionId] = answer;
  });

  const applicableQuestions = questions.filter((question) => isQuestionApplicable(question, normalized, questionMap));
  const applicableQuestionIds = new Set(applicableQuestions.map((question) => question.id));
  const cleanedAnswers = {};
  Object.entries(normalized).forEach(([questionId, value]) => {
    if (PRICING_CONTROL_ANSWER_IDS.has(questionId) || applicableQuestionIds.has(questionId)) {
      cleanedAnswers[questionId] = value;
    }
  });

  const missingRequired = applicableQuestions
    .filter((question) => question.required === true && !hasAnswer(cleanedAnswers[question.id]))
    .map((question) => question.id);
  if (String(cleanedAnswers.timing_preference || '').trim().toLowerCase() === 'later'
    && !hasAnswer(cleanedAnswers.scheduled_for_text)
    && questions.some((question) => question.id === 'scheduled_for_text')) {
    if (!missingRequired.includes('scheduled_for_text')) missingRequired.push('scheduled_for_text');
  }

  return { answers: cleanedAnswers, missingRequired };
}

function buildQuestionnaireHash(services = [], selectedOptionId = '') {
  const source = {
    selectedOptionId: String(selectedOptionId || '').trim().toLowerCase() || '',
    services: services
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((service) => ({
        id: service.id,
        categoryId: service.categoryId,
        active: service.active,
        approved: service.approved,
        optionApplicationMode: service.optionApplicationMode || 'per_option',
        options: Array.isArray(service.options) ? service.options : [],
        pricing: service.pricing,
        includedServiceIds: service.includedServiceIds,
        questionnaire: service.questionnaire,
      })),
  };
  return createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

function validateAndResolveOptionSelection(services = [], selectedOptionId = '') {
  const normalizedOptionId = String(selectedOptionId || '').trim().toLowerCase();
  const optionServices = (Array.isArray(services) ? services : [])
    .filter((service) => Array.isArray(service?.options) && service.options.length > 0);
  if (!optionServices.length) {
    return { selectedOption: null, selectedOptionId: '' };
  }
  if (!normalizedOptionId) {
    const error = new Error('Please choose a service option before requesting a quote.');
    error.code = 'missing-service-option';
    throw error;
  }
  for (const service of optionServices) {
    const match = resolveSelectedServiceOption(service, normalizedOptionId);
    if (match) {
      return { selectedOption: match, selectedOptionId: match.id };
    }
  }
  const error = new Error('The selected service option is unavailable.');
  error.code = 'invalid-service-option';
  throw error;
}

function resolveOptionDisplayLabels(question, rawAnswer, normalizedAnswers = {}) {
  const options = Array.isArray(question?.options) ? question.options : [];
  const values = Array.isArray(rawAnswer) ? rawAnswer : [rawAnswer];
  if (!options.length) {
    return values.map((val) => String(val ?? '').trim()).filter(Boolean);
  }
  const labels = [];
  for (const val of values) {
    const valLower = String(val ?? '').trim().toLowerCase();
    if (!valLower) continue;
    const match = options.find((opt) => String(opt?.value || opt?.id || '').trim().toLowerCase() === valLower);
    if (match) {
      if (match.dependsOn && match.dependsOn.questionId) {
        const parentVal = normalizedAnswers?.[match.dependsOn.questionId];
        const parentVals = Array.isArray(parentVal)
          ? parentVal.map((item) => String(item || '').trim().toLowerCase())
          : [String(parentVal || '').trim().toLowerCase()];
        const expectedVals = [
          ...(Array.isArray(match.dependsOn.optionValues) ? match.dependsOn.optionValues : []),
          match.dependsOn.optionValue ?? '',
        ].map((item) => String(item || '').trim().toLowerCase()).filter(Boolean);
        if (expectedVals.length && !parentVals.some((item) => expectedVals.includes(item))) {
          continue;
        }
      }
      labels.push(String(match.label || match.value || val).trim());
    } else {
      labels.push(String(val).trim());
    }
  }
  return labels;
}

function findOwningServiceForQuestion(services = [], questionId = '', selectedPackageId = '') {
  const normalizedQid = String(questionId || '').trim();
  if (!normalizedQid) return null;
  const ordered = [
    ...services.filter((s) => s?.id === selectedPackageId),
    ...services.filter((s) => s?.id !== selectedPackageId),
  ];
  for (const service of ordered) {
    const reqList = Array.isArray(service?.questionnaire?.required) ? service.questionnaire.required : [];
    const optList = Array.isArray(service?.questionnaire?.optional) ? service.questionnaire.optional : [];
    if (reqList.some((q) => String(q?.id || '').trim() === normalizedQid)
      || optList.some((q) => String(q?.id || '').trim() === normalizedQid)) {
      return service;
    }
  }
  return services[0] || null;
}

function buildSavedQuestionAnswersSnapshot({
  services = [],
  selectedPackageId = '',
  selectedOptionId = '',
  structuredAnswers = {},
} = {}) {
  const normalizedServices = (Array.isArray(services) ? services : [])
    .map((entry) => normalizeServiceCatalogEntry(entry))
    .filter(Boolean);
  const resolvedOptionSelection = normalizedServices.length
    ? (() => {
      try {
        return validateAndResolveOptionSelection(normalizedServices, selectedOptionId);
      } catch {
        return { selectedOption: null, selectedOptionId: String(selectedOptionId || '').trim().toLowerCase() };
      }
    })()
    : { selectedOption: null, selectedOptionId: String(selectedOptionId || '').trim().toLowerCase() };

  const questions = getQuestionnaireForSelection({
    services: normalizedServices,
    selectedPackageId: String(selectedPackageId || '').trim().toLowerCase(),
    selectedOptionId: resolvedOptionSelection.selectedOptionId,
  });
  const questionMap = new Map(questions.map((question) => [question.id, question]));
  const applicableQuestions = questions.filter((question) => isQuestionApplicable(question, structuredAnswers, questionMap));

  const saved = [];
  for (const question of applicableQuestions) {
    const rawAnswer = structuredAnswers?.[question.id];
    if (!hasAnswer(rawAnswer)) continue;

    const ownerService = findOwningServiceForQuestion(normalizedServices, question.id, selectedPackageId);
    const options = Array.isArray(question.options) ? question.options : [];
    const values = Array.isArray(rawAnswer) ? rawAnswer : [rawAnswer];

    let adderAmount = 0;
    let materialAmount = 0;
    let combinedMultiplier = 1;

    for (const val of values) {
      const valLower = String(val ?? '').trim().toLowerCase();
      if (!valLower) continue;
      const choice = options.find((opt) => String(opt?.value || opt?.id || '').trim().toLowerCase() === valLower);
      if (!choice) continue;
      if (choice.dependsOn && choice.dependsOn.questionId) {
        const parentVal = structuredAnswers?.[choice.dependsOn.questionId];
        const parentVals = Array.isArray(parentVal)
          ? parentVal.map((item) => String(item || '').trim().toLowerCase())
          : [String(parentVal || '').trim().toLowerCase()];
        const expectedVals = [
          ...(Array.isArray(choice.dependsOn.optionValues) ? choice.dependsOn.optionValues : []),
          choice.dependsOn.optionValue ?? '',
        ].map((item) => String(item || '').trim().toLowerCase()).filter(Boolean);
        if (expectedVals.length && !parentVals.some((item) => expectedVals.includes(item))) {
          continue;
        }
      }
      adderAmount += Number(choice.priceAdder || 0);
      materialAmount += Number(choice.materialAdder || 0);
      const factor = Number(choice.factor ?? choice.multiplier ?? 1);
      if (choice.pricingType === 'multiplier' && Number.isFinite(factor) && factor !== 1) {
        combinedMultiplier *= factor;
      }
    }

    const answerLabels = resolveOptionDisplayLabels(question, rawAnswer, structuredAnswers);
    const answerLabel = answerLabels.join(', ') || (Array.isArray(rawAnswer) ? rawAnswer.join(', ') : String(rawAnswer));
    const roundedAdder = Math.round(adderAmount * 100) / 100;
    const roundedMaterial = Math.round(materialAmount * 100) / 100;
    const roundedMultiplier = combinedMultiplier !== 1 ? Math.round(combinedMultiplier * 1000) / 1000 : null;
    const pricingEffect = roundedAdder > 0
      ? 'adder'
      : roundedMaterial > 0
        ? 'materials'
        : roundedMultiplier
          ? 'multiplier'
          : 'included';

    saved.push({
      questionId: String(question.id),
      prompt: String(question.prompt || question.label || question.id).trim(),
      answer: Array.isArray(rawAnswer) ? rawAnswer.map((item) => String(item ?? '').trim()) : String(rawAnswer ?? '').trim(),
      answerLabel,
      answerType: String(question.answerType || 'text').trim().toLowerCase(),
      required: question.required === true,
      serviceId: ownerService?.id || null,
      serviceLabel: ownerService?.label || null,
      pricingEffect,
      amount: roundedAdder,
      materialAmount: roundedMaterial,
      multiplier: roundedMultiplier,
    });
  }

  return saved;
}

function quoteFromCatalogEntries({
  entries = [],
  categoryId = '',
  serviceIds = [],
  selectedPackageId = '',
  selectedOptionId = '',
  structuredAnswers = {},
  strictUnknownAnswers = true,
  allowIncompletePreview = false,
  signalContext = {},
  currency = 'ZAR',
} = {}) {
  const normalizedCategoryId = String(categoryId || '').trim().toLowerCase();
  let normalizedServiceIds = [...new Set((Array.isArray(serviceIds) ? serviceIds : [])
    .map((serviceId) => String(serviceId || '').trim().toLowerCase())
    .filter(Boolean))];
  if (!normalizedCategoryId) throw new Error('A category is required.');

  const catalogEntries = entries.map((entry) => normalizeServiceCatalogEntry(entry)).filter(Boolean);
  const catalogById = new Map(catalogEntries.map((service) => [service.id, service]));
  const packageId = String(selectedPackageId || '').trim().toLowerCase();
  const packageService = packageId ? catalogById.get(packageId) : null;
  if (packageId && (!packageService || packageService.categoryId !== normalizedCategoryId || !packageService.active || !packageService.approved)) {
    throw new Error('The selected service package is unavailable.');
  }
  if (!normalizedServiceIds.length && packageService) {
    normalizedServiceIds = packageService.includedServiceIds.length
      ? [...packageService.includedServiceIds]
      : [packageId];
  }
  if (!normalizedServiceIds.length) throw new Error('At least one service is required.');
  const missingIds = normalizedServiceIds.filter((serviceId) => !catalogById.has(serviceId));
  if (missingIds.length) throw new Error('One or more selected services are unavailable.');

  const selectedServices = normalizedServiceIds.map((serviceId) => catalogById.get(serviceId));
  const selectedQuestionnaireServices = packageId && !normalizedServiceIds.includes(packageId)
    ? [...selectedServices, catalogById.get(packageId)]
    : selectedServices;
  if (selectedQuestionnaireServices.some((service) => !service || service.categoryId !== normalizedCategoryId || service.active !== true || service.approved !== true)) {
    throw new Error('One or more selected services are no longer available for quoting.');
  }
  const resolvedOptionSelection = validateAndResolveOptionSelection(selectedQuestionnaireServices, selectedOptionId);
  const questions = getQuestionnaireForSelection({
    services: selectedQuestionnaireServices,
    selectedPackageId: packageId,
    selectedOptionId: resolvedOptionSelection.selectedOptionId,
  });
  const validation = normalizeAndValidateAnswers({
    answers: structuredAnswers,
    questions,
    strictUnknown: strictUnknownAnswers,
  });
  if (!allowIncompletePreview && validation.missingRequired.length) {
    const error = new Error('Required service details are missing.');
    error.code = 'missing-required-answers';
    error.missingQuestionIds = validation.missingRequired;
    throw error;
  }

  const getServiceById = (serviceId) => catalogById.get(String(serviceId || '').trim().toLowerCase()) || null;
  const firstService = selectedServices[0];
  const engine = createCategoryPricingEngine(normalizedCategoryId, {
    getCategoryById: () => ({ id: normalizedCategoryId, label: firstService.categoryName || normalizedCategoryId }),
    getServiceById,
  });
  const result = engine({
    serviceIds: normalizedServiceIds,
    selectedOptionId: resolvedOptionSelection.selectedOptionId,
    structuredAnswers: validation.answers,
    signalContext,
    currency,
  });
  const questionAnswers = buildSavedQuestionAnswersSnapshot({
    services: selectedQuestionnaireServices,
    selectedPackageId: packageId,
    selectedOptionId: resolvedOptionSelection.selectedOptionId,
    structuredAnswers: validation.answers,
  });
  return {
    ...result,
    quoteId: `service_quote_${randomUUID()}`,
    selectedPackageId: packageId || null,
    selectedOptionId: resolvedOptionSelection.selectedOption?.id || null,
    selectedOptionTitle: resolvedOptionSelection.selectedOption?.title || null,
    structuredAnswers: validation.answers,
    questionAnswers,
    missingQuestionIds: validation.missingRequired,
    questionnaireVersion: buildQuestionnaireHash(selectedQuestionnaireServices, resolvedOptionSelection.selectedOptionId),
    serviceCatalogVersion: buildQuestionnaireHash(selectedServices, resolvedOptionSelection.selectedOptionId),
    quotedAt: new Date().toISOString(),
  };
}

const LIVE_DEMAND_REQUEST_STATUSES = [
  'matching',
  'helper_found',
  'busy_helper_confirmation',
  'helper_queued',
  'accepted',
  'driving',
  'en_route',
  'buying_resources',
  'arrived',
  'work_started',
];

function hasFiniteSignalCount(value) {
  return value !== null && value !== undefined && value !== '' && typeof value !== 'boolean' && typeof value !== 'object'
    && Number.isFinite(Number(value)) && Number(value) >= 0;
}

async function resolveMarketplaceSignalContext({
  db,
  categoryId = '',
  excludeRequestId = '',
  signalContext = {},
} = {}) {
  const baseContext = signalContext && typeof signalContext === 'object' ? { ...signalContext } : {};
  const hasExplicitDemand = hasFiniteSignalCount(baseContext.demand ?? baseContext.activeRequests);
  const hasExplicitSupply = hasFiniteSignalCount(baseContext.supply ?? baseContext.onlineHelpers ?? baseContext.onlineTutors);
  if ((hasExplicitDemand && hasExplicitSupply) || hasFiniteSignalCount(baseContext.demandSupplyMultiplier)) {
    return baseContext;
  }

  if (!db || typeof db.collection !== 'function') {
    return baseContext;
  }

  const normalizedCategoryId = String(categoryId || '').trim().toLowerCase();
  const excludedId = String(excludeRequestId || '').trim();

  try {
    const requestsCollection = db.collection('serviceRequests');
    const dispatchCollection = db.collection('helperDispatchIndex');
    if (typeof requestsCollection?.where !== 'function' || typeof dispatchCollection?.where !== 'function') {
      return baseContext;
    }

    const [activeRequestsSnap, onlineHelpersSnap] = await Promise.all([
      requestsCollection.where('status', 'in', LIVE_DEMAND_REQUEST_STATUSES).get(),
      dispatchCollection.where('online', '==', true).get(),
    ]);

    const demandCount = (activeRequestsSnap?.docs || []).filter((docSnap) => {
      if (excludedId && docSnap.id === excludedId) return false;
      if (!normalizedCategoryId) return true;
      const data = typeof docSnap.data === 'function' ? (docSnap.data() || {}) : {};
      const docCategory = String(data.categoryId || data.requestPayload?.categoryId || '').trim().toLowerCase();
      return !docCategory || docCategory === normalizedCategoryId;
    }).length;

    const supplyCount = (onlineHelpersSnap?.docs || []).filter((docSnap) => {
      const data = typeof docSnap.data === 'function' ? (docSnap.data() || {}) : {};
      const activeRole = String(data.activeRole || '').trim().toLowerCase();
      if (activeRole && activeRole !== 'helper') return false;
      if (data.suspended === true || data.blocked === true || String(data.accountStatus || '').trim().toLowerCase() === 'pending_deletion') {
        return false;
      }
      if (!normalizedCategoryId || !Array.isArray(data.categoryIds) || !data.categoryIds.length) {
        return true;
      }
      return data.categoryIds.some((id) => String(id || '').trim().toLowerCase() === normalizedCategoryId);
    }).length;

    return {
      ...baseContext,
      ...(hasExplicitDemand ? {} : { demand: demandCount, activeRequests: demandCount }),
      ...(hasExplicitSupply ? {} : { supply: supplyCount, onlineHelpers: supplyCount }),
    };
  } catch {
    return baseContext;
  }
}

async function quoteFromFirestore({ db, ...input }) {
  const packageId = String(input.selectedPackageId || '').trim().toLowerCase();
  let requestedServiceIds = Array.isArray(input.serviceIds) ? input.serviceIds : [];
  if (!requestedServiceIds.length && packageId) {
    const packageSnap = await db.collection('serviceCatalog').doc(packageId).get();
    const packageData = packageSnap.exists ? packageSnap.data() || {} : {};
    requestedServiceIds = Array.isArray(packageData.includedServiceIds) && packageData.includedServiceIds.length
      ? packageData.includedServiceIds
      : [packageId];
  }
  const serviceIds = [...new Set(requestedServiceIds
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean))];
  const catalogIds = [...new Set([...serviceIds, ...(packageId ? [packageId] : [])])];
  if (!serviceIds.length || serviceIds.length > 30 || catalogIds.length > 31) throw new Error('A valid selection of services is required.');
  const snapshots = await db.getAll(...catalogIds.map((serviceId) => db.collection('serviceCatalog').doc(serviceId)));
  const entries = snapshots
    .filter((snapshot) => snapshot.exists)
    .map((snapshot) => ({ id: snapshot.id, ...snapshot.data() }));
  const resolvedSignalContext = await resolveMarketplaceSignalContext({
    db,
    categoryId: input.categoryId,
    signalContext: input.signalContext,
  });
  return quoteFromCatalogEntries({
    ...input,
    serviceIds,
    entries,
    signalContext: resolvedSignalContext,
  });
}

module.exports = {
  LIVE_DEMAND_REQUEST_STATUSES,
  buildQuestionnaireHash,
  buildSavedQuestionAnswersSnapshot,
  getQuestionnaireForSelection,
  isQuestionApplicable,
  normalizeAndValidateAnswers,
  quoteFromCatalogEntries,
  quoteFromFirestore,
  resolveMarketplaceSignalContext,
  validateAndResolveOptionSelection,
};
