'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeMinimumNegotiatedTotal,
  computeNegotiatedPriceBreakdown,
  getServiceHelperPayoutBreakdown,
} = require('./serviceRequestBilling');
const {
  ALLOWED_ADJUSTMENT_STATUSES,
  buildAdjustmentProposal,
  buildConfirmedAdjustmentUpdates,
  buildDeclinedAdjustmentUpdates,
  buildWhatsAppAdjustmentConfirmationMessage,
  resolveAdjustmentPricingPreview,
} = require('./serviceRequestAdjustment');

const HAIR_SERVICE_CATALOG = [
  {
    id: 'hairstyles',
    categoryId: 'beauty',
    categoryName: 'Beauty',
    label: 'Hairstyles',
    active: true,
    approved: true,
    type: 'service',
    optionApplicationMode: 'per_option',
    pricing: { basePrice: 250, travelFee: 35 },
    options: [
      { id: 'cornrows', title: 'Cornrows', price: 250, selectedQuestionIds: ['people_count'] },
      { id: 'knotless_braids', title: 'Knotless Braids', price: 450, selectedQuestionIds: ['people_count', 'braid_length'] },
    ],
    questionnaire: {
      required: [
        {
          id: 'people_count',
          prompt: 'How many people?',
          answerType: 'enum',
          options: [
            { value: '1', label: '1 person', priceAdder: 0 },
            { value: '2', label: '2 people', priceAdder: 200 },
          ],
        },
      ],
      optional: [
        {
          id: 'braid_length',
          prompt: 'Braid length',
          answerType: 'enum',
          options: [
            { value: 'shoulder', label: 'Shoulder', priceAdder: 0 },
            { value: 'waist', label: 'Waist', priceAdder: 100 },
          ],
        },
      ],
    },
  },
];

test('deducts travel and booking fee first then splits remaining labor 75/25', () => {
  const breakdown = computeNegotiatedPriceBreakdown({
    negotiatedTotal: 339,
    travelFeeAmount: 35,
    bookingFeeAmount: 4,
    referenceSystemTotal: 400,
  });

  // 339 - 4 booking - 35 travel = 300 labor -> 75% (225) helper / 25% (75) platform
  assert.equal(breakdown.customerChargeAmount, 339);
  assert.equal(breakdown.bookingFeeAmount, 4);
  assert.equal(breakdown.travelAmount, 35);
  assert.equal(breakdown.laborAmount, 300);
  assert.equal(breakdown.helperLaborAmount, 225);
  assert.equal(breakdown.platformLaborAmount, 75);
  assert.equal(breakdown.helperAmount, 260);
  assert.equal(breakdown.platformAmount, 79);
  assert.equal(breakdown.helperAmount + breakdown.platformAmount, 339);
  assert.equal(breakdown.minAllowedTotal, 200);
  assert.equal(breakdown.meetsMinimumFloor, true);
});

test('enforces 50% minimum floor using ceil rounding and handles small amounts safely', () => {
  assert.equal(computeMinimumNegotiatedTotal(301), 151);
  assert.equal(computeMinimumNegotiatedTotal(300), 150);

  const belowFloor = computeNegotiatedPriceBreakdown({
    negotiatedTotal: 149,
    travelFeeAmount: 35,
    bookingFeeAmount: 3,
    referenceSystemTotal: 300,
  });
  assert.equal(belowFloor.meetsMinimumFloor, false);

  const clampedSmall = computeNegotiatedPriceBreakdown({
    negotiatedTotal: 30,
    travelFeeAmount: 35,
    bookingFeeAmount: 2,
    referenceSystemTotal: 60,
  });
  assert.equal(clampedSmall.bookingFeeAmount, 2);
  assert.equal(clampedSmall.travelAmount, 28);
  assert.equal(clampedSmall.laborAmount, 0);
  assert.equal(clampedSmall.helperAmount + clampedSmall.platformAmount, 30);
});

test('recalculates system price when option and people count change and bases 50% floor on new total', () => {
  const originalRequest = {
    id: 'req_123',
    categoryId: 'beauty',
    serviceIds: ['hairstyles'],
    selectedOptionId: 'cornrows',
    selectedOptionTitle: 'Cornrows',
    totalAmount: 288,
    requestPayload: {
      serviceIds: ['hairstyles'],
      selectedOptionId: 'cornrows',
      selectedOptionTitle: 'Cornrows',
      structuredAnswers: { people_count: '1', travel_distance_km: 5 },
    },
    pricingSnapshot: {
      subtotal: 250,
      travelFee: 35,
      bookingFee: 3,
      total: 288,
      demandSupplyMultiplier: 1,
    },
  };

  const preview = resolveAdjustmentPricingPreview({
    request: originalRequest,
    catalogEntries: HAIR_SERVICE_CATALOG,
    selectedOptionId: 'knotless_braids',
    structuredAnswers: { people_count: '2', braid_length: 'waist' },
    negotiatedTotal: 400,
    allowIncompletePreview: false,
  });

  // Knotless braids base depends on catalog option/people: 450 + 200 + 100 = 750 labor + 35 travel + 5 booking = 790
  assert.equal(preview.selectionChanged, true);
  assert.equal(preview.selectedOptionId, 'knotless_braids');
  assert.equal(preview.selectedOptionTitle, 'Knotless Braids');
  assert.equal(preview.recalculatedSystemTotal > originalRequest.totalAmount, true);
  assert.equal(preview.minAllowedTotal, Math.ceil(preview.recalculatedSystemTotal * 0.5));
  assert.equal(preview.meetsMinimumFloor, 400 >= preview.minAllowedTotal);
});

test('confirms adjustment atomically and keeps getServiceHelperPayoutBreakdown aligned with negotiated split', () => {
  assert.equal(ALLOWED_ADJUSTMENT_STATUSES.has('arrived'), true);
  assert.equal(ALLOWED_ADJUSTMENT_STATUSES.has('work_started'), true);
  assert.equal(ALLOWED_ADJUSTMENT_STATUSES.has('driving'), false);
  assert.equal(ALLOWED_ADJUSTMENT_STATUSES.has('completed'), false);

  const request = {
    id: 'req_lock_1',
    topic: 'Hairstyles',
    categoryId: 'beauty',
    serviceIds: ['hairstyles'],
    selectedOptionId: 'cornrows',
    selectedOptionTitle: 'Cornrows',
    totalAmount: 288,
    requestPayload: {
      serviceIds: ['hairstyles'],
      selectedOptionId: 'cornrows',
      structuredAnswers: { people_count: '1' },
    },
    pricingSnapshot: {
      subtotal: 250,
      travelFee: 35,
      bookingFee: 3,
      total: 288,
    },
    helperAssignment: { helperId: 'helper_1', helperName: 'Thandi' },
  };

  const preview = resolveAdjustmentPricingPreview({
    request,
    catalogEntries: HAIR_SERVICE_CATALOG,
    selectedOptionId: 'cornrows',
    structuredAnswers: { people_count: '2' },
    negotiatedTotal: 400,
    allowIncompletePreview: false,
  });

  const proposal = buildAdjustmentProposal({
    request,
    helperId: 'helper_1',
    preview,
    nowMs: 1_700_000_000_000,
  });

  const waMsg = buildWhatsAppAdjustmentConfirmationMessage({
    request,
    proposal,
    helperName: 'Thandi',
    confirmActionId: 'wa_confirm_1',
    declineActionId: 'wa_decline_1',
  });
  assert.match(waMsg.text, /Agreed final total: R400 ZAR/);
  assert.equal(waMsg.interactive.action.buttons[0].reply.id, 'wa_adj_confirm_wa_confirm_1');
  assert.equal(waMsg.interactive.action.buttons[1].reply.id, 'wa_adj_decline_wa_decline_1');

  const updates = buildConfirmedAdjustmentUpdates({
    request,
    proposal,
    confirmedVia: 'whatsapp',
    nowMs: 1_700_000_050_000,
  });

  assert.equal(updates.totalAmount, 400);
  assert.equal(updates.pricingSnapshot.total, 400);
  assert.equal(updates.pricingSnapshot.includesWaitingFee, true);
  assert.equal(updates.pendingPriceAdjustment.status, 'confirmed');
  assert.equal(updates.adjustmentHistory.length, 1);

  const finalizedBreakdown = getServiceHelperPayoutBreakdown(
    { ...request, ...updates },
    { closureType: 'completed', waitingCost: 0 },
  );
  assert.equal(finalizedBreakdown.customerChargeAmount, 400);
  assert.equal(finalizedBreakdown.helperAmount, updates.helperPayoutBreakdown.helperAmount);
  assert.equal(finalizedBreakdown.platformAmount, updates.helperPayoutBreakdown.platformAmount);
});

test('declined proposal preserves original locked quote and selection', () => {
  const request = {
    id: 'req_dec_1',
    totalAmount: 288,
    pricingSnapshot: { subtotal: 250, travelFee: 35, bookingFee: 3, total: 288 },
  };
  const proposal = {
    proposalId: 'adj_1',
    status: 'awaiting_customer_confirmation',
    originalQuotedTotal: 288,
    previousLockedTotal: 288,
    recalculatedSystemTotal: 500,
    negotiatedTotal: 420,
    proposedSelection: { selectedOptionId: 'knotless_braids', selectedOptionTitle: 'Knotless Braids' },
  };
  const declinePatch = buildDeclinedAdjustmentUpdates({
    request,
    proposal,
    actor: 'customer',
    resolvedVia: 'whatsapp',
    nowMs: 1_700_000_090_000,
  });

  assert.equal(declinePatch.totalAmount, undefined);
  assert.equal(declinePatch.pricingSnapshot, undefined);
  assert.equal(declinePatch.pendingPriceAdjustment.status, 'declined');
  assert.equal(declinePatch.adjustmentHistory[0].status, 'declined');
});

test('strict submission blocks missing required option questions while preview returns missingQuestionIds', () => {
  const request = {
    id: 'req_missing_1',
    categoryId: 'beauty',
    serviceIds: ['hairstyles'],
    selectedOptionId: 'cornrows',
    totalAmount: 288,
    requestPayload: {
      serviceIds: ['hairstyles'],
      selectedOptionId: 'cornrows',
      structuredAnswers: { people_count: '1' },
    },
    pricingSnapshot: {
      subtotal: 250,
      travelFee: 35,
      bookingFee: 3,
      total: 288,
    },
  };

  const incompletePreview = resolveAdjustmentPricingPreview({
    request,
    catalogEntries: HAIR_SERVICE_CATALOG,
    selectedOptionId: 'knotless_braids',
    structuredAnswers: {},
    allowIncompletePreview: true,
  });
  assert.deepEqual(incompletePreview.missingQuestionIds, ['people_count']);

  assert.throws(
    () => resolveAdjustmentPricingPreview({
      request,
      catalogEntries: HAIR_SERVICE_CATALOG,
      selectedOptionId: 'knotless_braids',
      structuredAnswers: {},
      allowIncompletePreview: false,
    }),
    (error) => error?.code === 'missing-required-answers' && Array.isArray(error.missingQuestionIds) && error.missingQuestionIds.includes('people_count'),
  );
});

test('helper withdrawal marks proposal withdrawn without mutating original quote', () => {
  const request = {
    id: 'req_withdraw_1',
    totalAmount: 288,
    pricingSnapshot: { subtotal: 250, travelFee: 35, bookingFee: 3, total: 288 },
  };
  const proposal = {
    proposalId: 'adj_w1',
    status: 'awaiting_customer_confirmation',
    originalQuotedTotal: 288,
    previousLockedTotal: 288,
    recalculatedSystemTotal: 500,
    negotiatedTotal: 420,
    proposedSelection: { selectedOptionId: 'knotless_braids', selectedOptionTitle: 'Knotless Braids' },
  };
  const withdrawPatch = buildDeclinedAdjustmentUpdates({
    request,
    proposal,
    actor: 'helper',
    resolvedVia: 'helpers_app',
    nowMs: 1_700_000_120_000,
  });

  assert.equal(withdrawPatch.totalAmount, undefined);
  assert.equal(withdrawPatch.pricingSnapshot, undefined);
  assert.equal(withdrawPatch.pendingPriceAdjustment.status, 'withdrawn');
  assert.equal(withdrawPatch.adjustmentHistory[0].status, 'withdrawn');
});

