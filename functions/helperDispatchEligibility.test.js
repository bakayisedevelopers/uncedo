'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getHelperPayoutVerificationStatus,
  hasVerifiedHelperPayout,
  getApprovedActiveHelperServiceOfferings,
  getPendingActiveHelperServiceOfferings,
  buildHelperDispatchServiceIds,
  buildRequestedOptionQueryKeys,
  helperServiceOfferingMatchesRequest,
  hasHelperServiceOfferingBecomeDispatchEnabled,
} = require('./helperDispatchEligibility');

test('dispatch payout check accepts the canonical nested and legacy root status fields consistently', () => {
  assert.equal(getHelperPayoutVerificationStatus({ payout: { verificationStatus: 'verified' } }), 'verified');
  assert.equal(getHelperPayoutVerificationStatus({ payoutVerificationStatus: ' VERIFIED ' }), 'verified');
  assert.equal(hasVerifiedHelperPayout({ payout: { verificationStatus: 'verified' } }), true);
  assert.equal(hasVerifiedHelperPayout({ payoutVerificationStatus: 'verified' }), true);
  assert.equal(hasVerifiedHelperPayout({ payoutVerificationStatus: 'pending' }), false);
  assert.equal(hasVerifiedHelperPayout({ payout: { verificationStatus: 'pending' }, payoutVerificationStatus: 'verified' }), false);
});

test('option-level matching isolates per_option approvals while supporting unified and legacy 0-option services', () => {
  const catalogIndex = {
    activeEntries: [
      {
        id: 'hairstyles',
        categoryId: 'grooming',
        label: 'Hairstyles',
        optionApplicationMode: 'per_option',
        options: [
          { id: 'knotless_braids', title: 'Knotless Braids' },
          { id: 'buzz_cut', title: 'Buzz Cut' },
        ],
      },
      {
        id: 'home_cleaning',
        categoryId: 'cleaning',
        label: 'Home Cleaning',
        optionApplicationMode: 'unified',
        options: [
          { id: 'dishes', title: 'Dishes' },
          { id: 'laundry', title: 'Laundry' },
        ],
      },
      {
        id: 'legacy_errand',
        categoryId: 'errands',
        label: 'Errand Run',
        optionApplicationMode: 'per_option',
        options: [],
      },
    ],
    activeCatalogIds: new Set(['hairstyles', 'home_cleaning', 'legacy_errand']),
    byId: new Map([
      ['hairstyles', {
        id: 'hairstyles',
        categoryId: 'grooming',
        label: 'Hairstyles',
        optionApplicationMode: 'per_option',
        options: [{ id: 'knotless_braids', title: 'Knotless Braids' }, { id: 'buzz_cut', title: 'Buzz Cut' }],
      }],
      ['home_cleaning', {
        id: 'home_cleaning',
        categoryId: 'cleaning',
        label: 'Home Cleaning',
        optionApplicationMode: 'unified',
        options: [{ id: 'dishes', title: 'Dishes' }, { id: 'laundry', title: 'Laundry' }],
      }],
      ['legacy_errand', {
        id: 'legacy_errand',
        categoryId: 'errands',
        label: 'Errand Run',
        optionApplicationMode: 'per_option',
        options: [],
      }],
    ]),
  };

  const braidHelperOfferings = [{
    serviceId: 'hairstyles',
    categoryId: 'grooming',
    optionId: 'knotless_braids',
    applicationMode: 'option',
    status: 'approved',
    active: true,
    approved: true,
    verified: true,
  }];
  assert.equal(helperServiceOfferingMatchesRequest(braidHelperOfferings[0], 'grooming', ['hairstyles'], catalogIndex, 'knotless_braids'), true);
  assert.equal(helperServiceOfferingMatchesRequest(braidHelperOfferings[0], 'grooming', ['hairstyles'], catalogIndex, 'buzz_cut'), false);

  const braidDispatch = buildHelperDispatchServiceIds(braidHelperOfferings, catalogIndex);
  assert.equal(braidDispatch.approvedOptionKeys.includes('hairstyles::knotless_braids'), true);
  assert.equal(braidDispatch.approvedOptionKeys.includes('hairstyles::buzz_cut'), false);

  const unifiedCleanerOfferings = [{
    serviceId: 'home_cleaning',
    categoryId: 'cleaning',
    optionId: '',
    applicationMode: 'unified',
    status: 'approved',
    active: true,
    approved: true,
    verified: true,
  }];
  assert.equal(helperServiceOfferingMatchesRequest(unifiedCleanerOfferings[0], 'cleaning', ['home_cleaning'], catalogIndex, 'dishes'), true);
  assert.equal(helperServiceOfferingMatchesRequest(unifiedCleanerOfferings[0], 'cleaning', ['home_cleaning'], catalogIndex, 'laundry'), true);
  const queryKeys = buildRequestedOptionQueryKeys(['home_cleaning'], catalogIndex, 'dishes');
  assert.equal(queryKeys.requiresOptionMatch, true);
  assert.equal(queryKeys.optionQueryKeys.includes('home_cleaning::dishes'), true);
  assert.equal(queryKeys.optionQueryKeys.includes('home_cleaning::__unified__'), true);

  const legacyOffering = {
    serviceId: 'legacy_errand',
    categoryId: 'errands',
    optionId: '',
    applicationMode: 'legacy',
    status: 'approved',
    active: true,
    approved: true,
    verified: true,
  };
  assert.equal(helperServiceOfferingMatchesRequest(legacyOffering, 'errands', ['legacy_errand'], catalogIndex, ''), true);
});

test('dispatch matching relies strictly on serviceId and optionId even when service names or option titles change', () => {
  const catalogIndex = {
    activeEntries: [
      {
        id: 'hairstyles',
        categoryId: 'grooming',
        label: 'Renamed Braiding Studio',
        optionApplicationMode: 'per_option',
        options: [
          { id: 'knotless_braids', title: 'New Boxless Knotless Style' },
        ],
      },
      {
        id: 'box_braids_special',
        categoryId: 'grooming',
        label: 'Braids Special',
        optionApplicationMode: 'per_option',
        options: [],
      },
    ],
    activeCatalogIds: new Set(['hairstyles', 'box_braids_special']),
    byId: new Map([
      ['hairstyles', {
        id: 'hairstyles',
        categoryId: 'grooming',
        label: 'Renamed Braiding Studio',
        optionApplicationMode: 'per_option',
        options: [{ id: 'knotless_braids', title: 'New Boxless Knotless Style' }],
      }],
      ['box_braids_special', {
        id: 'box_braids_special',
        categoryId: 'grooming',
        label: 'Braids Special',
        optionApplicationMode: 'per_option',
        options: [],
      }],
    ]),
  };

  // Helper offering still carries an old display name, but canonical serviceId & optionId match.
  const staleNameOffering = {
    serviceId: 'hairstyles',
    serviceName: 'Old Hairstyles Name',
    categoryId: 'grooming',
    optionId: 'knotless_braids',
    optionTitle: 'Legacy Knotless Title',
    applicationMode: 'option',
    status: 'approved',
    active: true,
    approved: true,
    verified: true,
  };
  assert.equal(
    helperServiceOfferingMatchesRequest(staleNameOffering, 'grooming', ['hairstyles'], catalogIndex, 'knotless_braids'),
    true,
  );

  // Even if an offering's mutable serviceName happens to match another serviceId slug, it must NOT match by name.
  const misleadingNameOffering = {
    serviceId: 'hairstyles',
    serviceName: 'box_braids_special',
    categoryId: 'grooming',
    optionId: 'knotless_braids',
    optionTitle: 'Knotless Braids',
    applicationMode: 'option',
    status: 'approved',
    active: true,
    approved: true,
    verified: true,
  };
  assert.equal(
    helperServiceOfferingMatchesRequest(misleadingNameOffering, 'grooming', ['box_braids_special'], catalogIndex, ''),
    false,
  );

  const dispatch = buildHelperDispatchServiceIds([staleNameOffering], catalogIndex);
  assert.deepEqual(dispatch.serviceIds, ['hairstyles']);
  assert.deepEqual(dispatch.expandedServiceIds, ['hairstyles']);
  assert.deepEqual(dispatch.approvedOptionKeys, ['hairstyles::knotless_braids']);
});

test('unpublished catalog services are excluded from dispatch even when helper offerings retain approved status', () => {
  const catalogIndex = {
    activeEntries: [
      {
        id: 'barber',
        categoryId: 'grooming',
        label: 'Barber',
        active: true,
        approved: true,
        optionApplicationMode: 'per_option',
        options: [{ id: 'fade', title: 'Fade' }],
      },
    ],
    activeCatalogIds: new Set(['barber']),
    byId: new Map([
      ['barber', {
        id: 'barber',
        categoryId: 'grooming',
        label: 'Barber',
        active: true,
        approved: true,
        optionApplicationMode: 'per_option',
        options: [{ id: 'fade', title: 'Fade' }],
      }],
    ]),
  };

  const approvedOfferings = [
    {
      serviceId: 'barber',
      categoryId: 'grooming',
      optionId: 'fade',
      status: 'approved',
      active: true,
      approved: true,
      verified: true,
    },
    {
      serviceId: 'hairstyles', // Not in active catalogIndex because it became unpublished
      categoryId: 'grooming',
      optionId: 'knotless_braids',
      status: 'approved',
      active: true,
      approved: true,
      verified: true,
    },
  ];

  assert.equal(
    helperServiceOfferingMatchesRequest(approvedOfferings[1], 'grooming', ['hairstyles'], catalogIndex, 'knotless_braids'),
    false,
  );
  assert.equal(
    helperServiceOfferingMatchesRequest(approvedOfferings[0], 'grooming', ['barber'], catalogIndex, 'fade'),
    true,
  );

  const dispatch = buildHelperDispatchServiceIds(approvedOfferings, catalogIndex);
  assert.deepEqual(dispatch.serviceIds, ['barber']);
  assert.deepEqual(dispatch.approvedOptionKeys, ['barber::fade']);
});

test('per-option active toggle filters out disabled offerings for both verified and verification dispatch', () => {
  const catalogIndex = {
    activeEntries: [
      {
        id: 'hairstyles',
        categoryId: 'grooming',
        label: 'Hairstyles',
        active: true,
        approved: true,
        optionApplicationMode: 'per_option',
        options: [
          { id: 'knotless_braids', title: 'Knotless Braids' },
          { id: 'cornrows', title: 'Cornrows' },
        ],
      },
    ],
    activeCatalogIds: new Set(['hairstyles']),
    byId: new Map([
      ['hairstyles', {
        id: 'hairstyles',
        categoryId: 'grooming',
        label: 'Hairstyles',
        active: true,
        approved: true,
        optionApplicationMode: 'per_option',
        options: [
          { id: 'knotless_braids', title: 'Knotless Braids' },
          { id: 'cornrows', title: 'Cornrows' },
        ],
      }],
    ]),
  };

  const offerings = [
    {
      serviceId: 'hairstyles',
      categoryId: 'grooming',
      optionId: 'knotless_braids',
      status: 'approved',
      approved: true,
      verified: true,
      active: false, // Helper turned this option Off
    },
    {
      serviceId: 'hairstyles',
      categoryId: 'grooming',
      optionId: 'cornrows',
      status: 'pending',
      approved: false,
      verified: false,
      active: true, // Eligible for unverified verification jobs
    },
  ];

  assert.equal(getApprovedActiveHelperServiceOfferings(offerings).length, 0);
  assert.equal(getPendingActiveHelperServiceOfferings(offerings).length, 1);

  const dispatch = buildHelperDispatchServiceIds(offerings, catalogIndex);
  assert.deepEqual(dispatch.approvedOptionKeys, []);
  assert.deepEqual(dispatch.pendingOptionKeys, ['hairstyles::cornrows']);
  assert.deepEqual(dispatch.pendingServiceIds, ['hairstyles']);

  // Turning the pending offering off removes it from pendingOptionKeys as well
  const disabledPending = [{ ...offerings[1], active: false }];
  const disabledDispatch = buildHelperDispatchServiceIds(disabledPending, catalogIndex);
  assert.deepEqual(disabledDispatch.pendingOptionKeys, []);
  assert.deepEqual(disabledDispatch.pendingServiceIds, []);
});

test('hasHelperServiceOfferingBecomeDispatchEnabled detects enabling, creation, and approval transitions', () => {
  const approvedActive = {
    serviceId: 'hairstyles',
    optionId: 'knotless_braids',
    status: 'approved',
    approved: true,
    verified: true,
    active: true,
  };
  const approvedInactive = { ...approvedActive, active: false };
  const pendingActive = {
    serviceId: 'hairstyles',
    optionId: 'knotless_braids',
    status: 'pending',
    approved: false,
    verified: false,
    active: true,
  };
  const pendingInactive = { ...pendingActive, active: false };

  // Enabling an existing approved or pending service triggers pending-request matching
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(approvedInactive, approvedActive), true);
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(pendingInactive, pendingActive), true);

  // Creating a new active offering or approving an existing pending offering triggers matching
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(null, approvedActive), true);
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(null, pendingActive), true);
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(pendingActive, approvedActive), true);

  // Disabling, deleting, or updating unrelated fields on an already-enabled offering does not trigger
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(approvedActive, approvedInactive), false);
  assert.equal(hasHelperServiceOfferingBecomeDispatchEnabled(approvedActive, null), false);
  assert.equal(
    hasHelperServiceOfferingBecomeDispatchEnabled(approvedActive, { ...approvedActive, serviceName: 'Renamed' }),
    false,
  );
  assert.equal(
    hasHelperServiceOfferingBecomeDispatchEnabled(pendingActive, { ...pendingActive, serviceName: 'Renamed' }),
    false,
  );
});


