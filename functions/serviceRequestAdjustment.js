'use strict';

const { randomUUID } = require('node:crypto');
const {
  computeMinimumNegotiatedTotal,
  computeNegotiatedPriceBreakdown,
  computeServiceBookingFee,
  formatWholeRandDisplay,
  getServiceBookingFee,
  getServiceQuoteTotal,
  getServiceTravelFee,
  toWholeRand,
} = require('./serviceRequestBilling');
const {
  quoteFromCatalogEntries,
} = require('./serviceRequestPricing');

const ALLOWED_ADJUSTMENT_STATUSES = new Set(['arrived', 'work_started']);
const ADJUSTMENT_CONFIRMATION_TTL_MS = 30 * 60 * 1000;

function normalizeIdList(values = []) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean),
  )];
}

function normalizeStructuredAnswersObject(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next = {};
  Object.entries(raw).forEach(([key, value]) => {
    const cleanKey = String(key || '').trim();
    if (!cleanKey) return;
    if (Array.isArray(value)) {
      const cleaned = value.map((item) => String(item ?? '').trim()).filter(Boolean);
      if (cleaned.length) next[cleanKey] = cleaned;
      return;
    }
    if (value === null || value === undefined) return;
    const str = String(value).trim();
    if (str.length) next[cleanKey] = typeof value === 'number' ? value : str;
  });
  return next;
}

function stableAnswersEqual(left = {}, right = {}) {
  const ignoreKeys = new Set(['travel_distance_km', 'timing_preference', 'scheduled_for_text']);
  const normalizeForCompare = (obj) => {
    const entries = Object.entries(normalizeStructuredAnswersObject(obj))
      .filter(([key]) => !ignoreKeys.has(key))
      .sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(entries);
  };
  return normalizeForCompare(left) === normalizeForCompare(right);
}

function arraysEqual(left = [], right = []) {
  const a = [...normalizeIdList(left)].sort();
  const b = [...normalizeIdList(right)].sort();
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildAdjustedSummaryText({
  serviceLabel = '',
  selectedOptionTitle = '',
  questionAnswers = [],
  existingSummary = '',
} = {}) {
  const heading = selectedOptionTitle
    ? `${serviceLabel || 'Service'} — ${selectedOptionTitle}`
    : (serviceLabel || existingSummary || 'Service request');
  const details = (Array.isArray(questionAnswers) ? questionAnswers : [])
    .filter((item) => item?.prompt && item?.answerLabel)
    .slice(0, 6)
    .map((item) => `${item.prompt}: ${item.answerLabel}`);
  return details.length ? `${heading}\n${details.join('\n')}` : heading;
}

function getEffectiveRequestSelection(request = {}) {
  const payload = request.requestPayload || {};
  const categoryId = String(request.categoryId || payload.categoryId || '').trim().toLowerCase();
  const serviceIds = normalizeIdList(
    Array.isArray(request.serviceIds) && request.serviceIds.length
      ? request.serviceIds
      : payload.serviceIds,
  );
  const selectedPackageId = String(
    request.selectedPackageId
    || payload.selectedPackageId
    || request.pricingSnapshot?.selectedPackageId
    || '',
  ).trim().toLowerCase();
  const selectedOptionId = String(
    request.selectedOptionId
    || payload.selectedOptionId
    || request.pricingSnapshot?.selectedOptionId
    || '',
  ).trim().toLowerCase();
  const selectedOptionTitle = String(
    request.selectedOptionTitle
    || payload.selectedOptionTitle
    || request.pricingSnapshot?.selectedOptionTitle
    || '',
  ).trim();
  const structuredAnswers = normalizeStructuredAnswersObject(
    payload.structuredAnswers
    || request.structuredAnswers
    || request.pricingSnapshot?.structuredAnswers
    || {},
  );
  return {
    categoryId,
    serviceIds,
    selectedPackageId,
    selectedOptionId,
    selectedOptionTitle,
    structuredAnswers,
  };
}

function resolveAdjustmentPricingPreview({
  request = {},
  catalogEntries = [],
  serviceIds = null,
  selectedPackageId = null,
  selectedOptionId = null,
  structuredAnswers = null,
  negotiatedTotal = null,
  allowIncompletePreview = false,
  currency = 'ZAR',
} = {}) {
  const current = getEffectiveRequestSelection(request);
  const categoryId = current.categoryId;
  const nextServiceIds = serviceIds !== null && serviceIds !== undefined
    ? normalizeIdList(serviceIds)
    : current.serviceIds;
  const nextPackageId = selectedPackageId !== null && selectedPackageId !== undefined
    ? String(selectedPackageId || '').trim().toLowerCase()
    : current.selectedPackageId;
  const nextOptionId = selectedOptionId !== null && selectedOptionId !== undefined
    ? String(selectedOptionId || '').trim().toLowerCase()
    : current.selectedOptionId;

  const currentAnswers = current.structuredAnswers;
  const rawProvidedAnswers = structuredAnswers !== null && structuredAnswers !== undefined
    ? normalizeStructuredAnswersObject(structuredAnswers)
    : currentAnswers;

  const mergedAnswers = { ...rawProvidedAnswers };
  if (currentAnswers.travel_distance_km !== undefined && mergedAnswers.travel_distance_km === undefined) {
    mergedAnswers.travel_distance_km = currentAnswers.travel_distance_km;
  } else if (request.pricingSnapshot?.travelDistanceKm !== undefined && mergedAnswers.travel_distance_km === undefined) {
    mergedAnswers.travel_distance_km = request.pricingSnapshot.travelDistanceKm;
  }
  if (currentAnswers.timing_preference !== undefined && mergedAnswers.timing_preference === undefined) {
    mergedAnswers.timing_preference = currentAnswers.timing_preference;
  }
  if (currentAnswers.scheduled_for_text !== undefined && mergedAnswers.scheduled_for_text === undefined) {
    mergedAnswers.scheduled_for_text = currentAnswers.scheduled_for_text;
  }

  const selectionChanged = (
    !arraysEqual(nextServiceIds, current.serviceIds)
    || nextPackageId !== current.selectedPackageId
    || nextOptionId !== current.selectedOptionId
    || !stableAnswersEqual(mergedAnswers, currentAnswers)
  );

  const originalQuotedTotal = toWholeRand(
    request.pricingSnapshot?.originalQuotedTotal
    ?? getServiceQuoteTotal(request)
    ?? request.totalAmount
    ?? 0,
  );
  const currentQuotedTotal = toWholeRand(getServiceQuoteTotal(request) || request.totalAmount || originalQuotedTotal);
  const fixedTravelFee = toWholeRand(getServiceTravelFee(request));

  let recalculatedQuote = null;
  let missingQuestionIds = [];
  let incompleteErrorMessage = '';
  let recalculatedSubtotal = toWholeRand(Math.max(0, currentQuotedTotal - fixedTravelFee - (getServiceBookingFee(request) || 0)));
  let recalculatedBookingFee = toWholeRand(getServiceBookingFee(request));
  let recalculatedSystemTotal = currentQuotedTotal;
  let resolvedOptionId = current.selectedOptionId;
  let resolvedOptionTitle = current.selectedOptionTitle;
  let resolvedQuestionAnswers = Array.isArray(request.questionAnswers)
    ? request.questionAnswers
    : Array.isArray(request.requestPayload?.questionAnswers)
      ? request.requestPayload.questionAnswers
      : [];
  let resolvedAnswers = mergedAnswers;

  const hasCatalogData = Array.isArray(catalogEntries) && catalogEntries.length > 0 && categoryId;
  if (hasCatalogData && (selectionChanged || allowIncompletePreview === false)) {
    try {
      recalculatedQuote = quoteFromCatalogEntries({
        entries: catalogEntries,
        categoryId,
        serviceIds: nextServiceIds,
        selectedPackageId: nextPackageId,
        selectedOptionId: nextOptionId,
        structuredAnswers: mergedAnswers,
        strictUnknownAnswers: false,
        allowIncompletePreview,
        signalContext: {
          demandSupplyMultiplier: Number(request.pricingSnapshot?.demandSupplyMultiplier || 1) || 1,
        },
        currency,
      });
    } catch (error) {
      if (allowIncompletePreview && error?.code === 'missing-required-answers') {
        missingQuestionIds = Array.isArray(error.missingQuestionIds) ? error.missingQuestionIds : [];
        incompleteErrorMessage = error.message || 'Required service details are missing.';
        recalculatedQuote = quoteFromCatalogEntries({
          entries: catalogEntries,
          categoryId,
          serviceIds: nextServiceIds,
          selectedPackageId: nextPackageId,
          selectedOptionId: nextOptionId,
          structuredAnswers: mergedAnswers,
          strictUnknownAnswers: false,
          allowIncompletePreview: true,
          signalContext: {
            demandSupplyMultiplier: Number(request.pricingSnapshot?.demandSupplyMultiplier || 1) || 1,
          },
          currency,
        });
      } else {
        throw error;
      }
    }

    if (recalculatedQuote) {
      if (Array.isArray(recalculatedQuote.missingQuestionIds) && recalculatedQuote.missingQuestionIds.length) {
        missingQuestionIds = recalculatedQuote.missingQuestionIds;
        if (!incompleteErrorMessage) {
          incompleteErrorMessage = 'Required service details are missing.';
        }
      }
      resolvedOptionId = String(recalculatedQuote.selectedOptionId || nextOptionId || '').trim().toLowerCase();
      resolvedOptionTitle = String(recalculatedQuote.selectedOptionTitle || '').trim();
      resolvedQuestionAnswers = Array.isArray(recalculatedQuote.questionAnswers) ? recalculatedQuote.questionAnswers : [];
      resolvedAnswers = recalculatedQuote.structuredAnswers || mergedAnswers;
      if (selectionChanged) {
        recalculatedSubtotal = toWholeRand(recalculatedQuote.subtotal || 0);
        recalculatedBookingFee = toWholeRand(computeServiceBookingFee(recalculatedSubtotal + fixedTravelFee));
        recalculatedSystemTotal = toWholeRand(recalculatedSubtotal + fixedTravelFee + recalculatedBookingFee);
      } else {
        recalculatedSystemTotal = currentQuotedTotal;
      }
    }
  }

  const referenceSystemTotal = recalculatedSystemTotal > 0 ? recalculatedSystemTotal : currentQuotedTotal;
  const minAllowedTotal = computeMinimumNegotiatedTotal(referenceSystemTotal);

  const hasExplicitNegotiated = negotiatedTotal !== null && negotiatedTotal !== undefined && String(negotiatedTotal).trim() !== '';
  const parsedNegotiated = hasExplicitNegotiated ? Number(negotiatedTotal) : referenceSystemTotal;
  if (hasExplicitNegotiated && (!Number.isFinite(parsedNegotiated) || parsedNegotiated <= 0)) {
    const err = new Error('Enter a valid customer total amount.');
    err.code = 'invalid-negotiated-total';
    throw err;
  }

  const candidateTotal = toWholeRand(parsedNegotiated);
  const payoutBreakdown = computeNegotiatedPriceBreakdown({
    negotiatedTotal: candidateTotal,
    travelFeeAmount: fixedTravelFee,
    bookingFeeAmount: recalculatedBookingFee,
    referenceSystemTotal,
  });

  return {
    categoryId,
    serviceIds: nextServiceIds,
    selectedPackageId: nextPackageId || null,
    selectedOptionId: resolvedOptionId || null,
    selectedOptionTitle: resolvedOptionTitle || null,
    structuredAnswers: resolvedAnswers,
    questionAnswers: resolvedQuestionAnswers,
    selectionChanged,
    missingQuestionIds,
    incompleteErrorMessage,
    originalQuotedTotal,
    currentQuotedTotal,
    recalculatedSystemTotal: referenceSystemTotal,
    recalculatedSubtotal,
    travelFee: fixedTravelFee,
    bookingFee: payoutBreakdown.bookingFeeAmount,
    minAllowedTotal,
    negotiatedTotal: candidateTotal,
    isNegotiated: candidateTotal !== referenceSystemTotal,
    meetsMinimumFloor: payoutBreakdown.meetsMinimumFloor,
    payoutBreakdown,
    serviceCatalogVersion: recalculatedQuote?.serviceCatalogVersion || request.serviceCatalogVersion || '',
    questionnaireVersion: recalculatedQuote?.questionnaireVersion || request.questionnaireVersion || '',
  };
}

function buildAdjustmentProposal({
  request = {},
  helperId = '',
  preview = {},
  serviceLabel = '',
  nowMs = Date.now(),
  ttlMs = ADJUSTMENT_CONFIRMATION_TTL_MS,
} = {}) {
  const proposalId = `adj_${randomUUID()}`;
  const expiresAtMs = nowMs + Math.max(60_000, Number(ttlMs || ADJUSTMENT_CONFIRMATION_TTL_MS));
  const resolvedServiceLabel = String(
    serviceLabel
    || request.topic
    || request.subject
    || 'Service request',
  ).trim();
  const revisedSummary = buildAdjustedSummaryText({
    serviceLabel: resolvedServiceLabel,
    selectedOptionTitle: preview.selectedOptionTitle,
    questionAnswers: preview.questionAnswers,
    existingSummary: request.serviceSummary || request.description || '',
  });

  return {
    proposalId,
    status: 'awaiting_customer_confirmation',
    createdByHelperId: String(helperId || '').trim(),
    createdAtMs: nowMs,
    expiresAtMs,
    selectionChanged: Boolean(preview.selectionChanged),
    isNegotiated: Boolean(preview.isNegotiated),
    originalQuotedTotal: toWholeRand(preview.originalQuotedTotal),
    previousLockedTotal: toWholeRand(preview.currentQuotedTotal),
    recalculatedSystemTotal: toWholeRand(preview.recalculatedSystemTotal),
    minAllowedTotal: toWholeRand(preview.minAllowedTotal),
    negotiatedTotal: toWholeRand(preview.negotiatedTotal),
    travelFee: toWholeRand(preview.travelFee),
    bookingFee: toWholeRand(preview.bookingFee),
    payoutBreakdown: preview.payoutBreakdown,
    proposedSelection: {
      categoryId: preview.categoryId || request.categoryId || '',
      serviceIds: Array.isArray(preview.serviceIds) ? preview.serviceIds : [],
      selectedPackageId: preview.selectedPackageId || null,
      selectedOptionId: preview.selectedOptionId || null,
      selectedOptionTitle: preview.selectedOptionTitle || null,
      structuredAnswers: preview.structuredAnswers || {},
      questionAnswers: Array.isArray(preview.questionAnswers) ? preview.questionAnswers : [],
      serviceSummary: revisedSummary,
      serviceCatalogVersion: preview.serviceCatalogVersion || '',
      questionnaireVersion: preview.questionnaireVersion || '',
    },
  };
}

function buildConfirmedPricingLines({ proposal = {} } = {}) {
  const breakdown = proposal.payoutBreakdown || {};
  const lines = [
    {
      label: proposal.isNegotiated ? 'Service total (agreed on-site)' : 'Updated service total',
      amount: toWholeRand(breakdown.laborAmount || 0),
    },
    {
      label: 'Travel fee',
      amount: toWholeRand(breakdown.travelAmount || proposal.travelFee || 0),
    },
  ];
  const bookingFee = toWholeRand(breakdown.bookingFeeAmount ?? proposal.bookingFee ?? 0);
  if (bookingFee > 0) {
    lines.push({
      label: 'Booking fee',
      amount: bookingFee,
    });
  }
  return lines;
}

function buildConfirmedAdjustmentUpdates({
  request = {},
  proposal = {},
  confirmedVia = 'whatsapp',
  nowMs = Date.now(),
} = {}) {
  const proposed = proposal.proposedSelection || {};
  const breakdown = proposal.payoutBreakdown || {};
  const existingPayload = request.requestPayload || {};
  const existingPricing = request.pricingSnapshot || {};
  const existingHistory = Array.isArray(request.adjustmentHistory) ? request.adjustmentHistory : [];

  const confirmedProposal = {
    ...proposal,
    status: 'confirmed',
    confirmedAtMs: nowMs,
    confirmedVia,
  };

  const nextPricingSnapshot = {
    ...existingPricing,
    subtotal: Number(breakdown.laborAmount || 0),
    travelFee: Number(breakdown.travelAmount ?? proposal.travelFee ?? 0),
    bookingFee: Number(breakdown.bookingFeeAmount ?? proposal.bookingFee ?? 0),
    total: toWholeRand(proposal.negotiatedTotal),
    finalAmount: toWholeRand(proposal.negotiatedTotal),
    negotiatedTotal: toWholeRand(proposal.negotiatedTotal),
    recalculatedSystemTotal: toWholeRand(proposal.recalculatedSystemTotal),
    originalQuotedTotal: toWholeRand(proposal.originalQuotedTotal || existingPricing.originalQuotedTotal || existingPricing.total || 0),
    selectedPackageId: proposed.selectedPackageId ?? existingPricing.selectedPackageId ?? null,
    selectedOptionId: proposed.selectedOptionId ?? existingPricing.selectedOptionId ?? null,
    selectedOptionTitle: proposed.selectedOptionTitle ?? existingPricing.selectedOptionTitle ?? null,
    structuredAnswers: proposed.structuredAnswers || existingPricing.structuredAnswers || {},
    questionAnswers: Array.isArray(proposed.questionAnswers) ? proposed.questionAnswers : (existingPricing.questionAnswers || []),
    lines: buildConfirmedPricingLines({ proposal }),
    isAdjusted: true,
    isNegotiated: Boolean(proposal.isNegotiated),
    includesWaitingFee: true,
    adjustedAtMs: nowMs,
  };

  const nextPayload = {
    ...existingPayload,
    serviceIds: Array.isArray(proposed.serviceIds) && proposed.serviceIds.length ? proposed.serviceIds : (existingPayload.serviceIds || []),
    selectedPackageId: proposed.selectedPackageId ?? existingPayload.selectedPackageId ?? null,
    selectedOptionId: proposed.selectedOptionId ?? existingPayload.selectedOptionId ?? null,
    selectedOptionTitle: proposed.selectedOptionTitle ?? existingPayload.selectedOptionTitle ?? null,
    structuredAnswers: proposed.structuredAnswers || existingPayload.structuredAnswers || {},
    questionAnswers: Array.isArray(proposed.questionAnswers) ? proposed.questionAnswers : (existingPayload.questionAnswers || []),
    pricingSnapshot: nextPricingSnapshot,
  };

  const historyEntry = {
    proposalId: proposal.proposalId,
    status: 'confirmed',
    confirmedVia,
    selectionChanged: Boolean(proposal.selectionChanged),
    isNegotiated: Boolean(proposal.isNegotiated),
    selectedOptionId: proposed.selectedOptionId || null,
    selectedOptionTitle: proposed.selectedOptionTitle || null,
    originalQuotedTotal: toWholeRand(proposal.originalQuotedTotal),
    previousLockedTotal: toWholeRand(proposal.previousLockedTotal),
    recalculatedSystemTotal: toWholeRand(proposal.recalculatedSystemTotal),
    negotiatedTotal: toWholeRand(proposal.negotiatedTotal),
    helperAmount: Number(breakdown.helperAmount || 0),
    platformAmount: Number(breakdown.platformAmount || 0),
    createdAtMs: Number(proposal.createdAtMs || nowMs),
    resolvedAtMs: nowMs,
  };

  const nextSummary = String(proposed.serviceSummary || request.serviceSummary || '').trim();
  const nextOptionTitle = String(proposed.selectedOptionTitle || '').trim();

  return {
    serviceIds: nextPayload.serviceIds,
    selectedPackageId: nextPayload.selectedPackageId,
    selectedOptionId: nextPayload.selectedOptionId,
    selectedOptionTitle: nextOptionTitle || null,
    questionAnswers: nextPayload.questionAnswers,
    requestPayload: nextPayload,
    ...(nextSummary ? { serviceSummary: nextSummary, description: nextSummary } : {}),
    ...(proposed.serviceCatalogVersion ? { serviceCatalogVersion: proposed.serviceCatalogVersion } : {}),
    ...(proposed.questionnaireVersion ? { questionnaireVersion: proposed.questionnaireVersion } : {}),
    pricingSnapshot: nextPricingSnapshot,
    totalAmount: toWholeRand(proposal.negotiatedTotal),
    helperPayoutBreakdown: {
      ...breakdown,
      lockedAtMs: nowMs,
    },
    pendingPriceAdjustment: confirmedProposal,
    adjustmentHistory: [...existingHistory.slice(-19), historyEntry],
  };
}

function buildDeclinedAdjustmentUpdates({
  request = {},
  proposal = {},
  actor = 'customer',
  reason = '',
  resolvedVia = 'whatsapp',
  nowMs = Date.now(),
} = {}) {
  const existingHistory = Array.isArray(request.adjustmentHistory) ? request.adjustmentHistory : [];
  const nextStatus = actor === 'helper' ? 'withdrawn' : 'declined';
  const cleanReason = String(reason || '').trim().slice(0, 300);

  const nextPending = {
    ...proposal,
    status: nextStatus,
    resolvedAtMs: nowMs,
    resolvedVia,
    ...(cleanReason ? { declinedReason: cleanReason } : {}),
  };

  const historyEntry = {
    proposalId: proposal.proposalId,
    status: nextStatus,
    resolvedVia,
    selectionChanged: Boolean(proposal.selectionChanged),
    isNegotiated: Boolean(proposal.isNegotiated),
    selectedOptionId: proposal.proposedSelection?.selectedOptionId || null,
    selectedOptionTitle: proposal.proposedSelection?.selectedOptionTitle || null,
    originalQuotedTotal: toWholeRand(proposal.originalQuotedTotal),
    previousLockedTotal: toWholeRand(proposal.previousLockedTotal),
    recalculatedSystemTotal: toWholeRand(proposal.recalculatedSystemTotal),
    negotiatedTotal: toWholeRand(proposal.negotiatedTotal),
    createdAtMs: Number(proposal.createdAtMs || nowMs),
    resolvedAtMs: nowMs,
    ...(cleanReason ? { reason: cleanReason } : {}),
  };

  return {
    pendingPriceAdjustment: nextPending,
    adjustmentHistory: [...existingHistory.slice(-19), historyEntry],
  };
}

function buildWhatsAppAdjustmentConfirmationMessage({
  request = {},
  proposal = {},
  helperName = '',
  confirmActionId = '',
  declineActionId = '',
} = {}) {
  const safeHelperName = String(helperName || request.helperAssignment?.helperName || 'Your helper').trim();
  const refCode = String(request.id || '').slice(-6).toUpperCase();
  const refLabel = refCode ? `#${refCode} ` : '';
  const serviceName = String(
    request.reelTitle || request.requestPayload?.reelTitle || request.topic || request.subject || 'Service',
  ).trim();
  const optionTitle = String(proposal.proposedSelection?.selectedOptionTitle || '').trim();
  const serviceLine = optionTitle && (proposal.selectionChanged || !serviceName.toLowerCase().includes(optionTitle.toLowerCase()))
    ? `${serviceName} — ${optionTitle}`
    : serviceName;
  const previousTotal = formatWholeRandDisplay(proposal.previousLockedTotal || proposal.originalQuotedTotal || 0);
  const agreedTotal = formatWholeRandDisplay(proposal.negotiatedTotal || 0);

  const detailSnippets = (Array.isArray(proposal.proposedSelection?.questionAnswers) ? proposal.proposedSelection.questionAnswers : [])
    .filter((item) => item?.prompt && item?.answerLabel)
    .slice(0, 4)
    .map((item) => `• ${item.prompt}: *${item.answerLabel}*`);

  const lines = [
    `${refLabel}💬 *Confirm updated service price*`,
    ``,
    `*${safeHelperName}* updated your booking on-site:`,
    `• Service: *${serviceLine}*`,
    ...detailSnippets,
    `• Previous total: R${previousTotal} ZAR`,
    `• *Agreed final total: R${agreedTotal} ZAR*`,
    ``,
    `Tap *Confirm R${agreedTotal}* to lock this as your final price, or *Keep original* to keep R${previousTotal}.`,
  ];

  const text = lines.join('\n');
  const buttonBodyLines = [
    `${refLabel}*Confirm updated price with ${safeHelperName}*`,
    `*Service:* ${serviceLine}`,
    ...detailSnippets.slice(0, 2),
    `Previous: R${previousTotal} → *New total: R${agreedTotal} ZAR*`,
  ];
  const buttonBody = buttonBodyLines.join('\n').slice(0, 950);

  return {
    text,
    buttonBody,
    interactive: confirmActionId && declineActionId
      ? {
          type: 'button',
          body: { text: buttonBody },
          action: {
            buttons: [
              { type: 'reply', reply: { id: `wa_adj_confirm_${confirmActionId}`, title: `Confirm R${agreedTotal}`.slice(0, 20) } },
              { type: 'reply', reply: { id: `wa_adj_decline_${declineActionId}`, title: 'Keep original' } },
            ],
          },
        }
      : null,
  };
}

module.exports = {
  ADJUSTMENT_CONFIRMATION_TTL_MS,
  ALLOWED_ADJUSTMENT_STATUSES,
  buildAdjustmentProposal,
  buildConfirmedAdjustmentUpdates,
  buildDeclinedAdjustmentUpdates,
  buildWhatsAppAdjustmentConfirmationMessage,
  getEffectiveRequestSelection,
  resolveAdjustmentPricingPreview,
};
