'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildWhatsAppMlContextDigest,
  createEmptyMlProfile,
  getSouthAfricanContext,
  rankFeedItems,
  rankWhatsAppServices,
  recordMlInteraction,
} = require('./feedRecommendationEngine');

const SAMPLE_ITEMS = [
  {
    id: 'cleaning__deep_clean',
    serviceId: 'cleaning',
    optionId: 'deep_clean',
    optionTitle: 'Deep Home Clean',
    title: 'Deep Home Clean',
    categoryId: 'cleaning',
    categoryName: 'Cleaning',
    description: 'Indoor deep clean for kitchens, bathrooms, and floors.',
    priceValue: 450,
  },
  {
    id: 'cleaning__quick_clean',
    serviceId: 'cleaning',
    optionId: 'quick_clean',
    optionTitle: 'Standard Quick Clean',
    title: 'Standard Quick Clean',
    categoryId: 'cleaning',
    categoryName: 'Cleaning',
    description: 'Affordable quick clean for studios and flats.',
    priceValue: 200,
  },
  {
    id: 'beauty_braids__knotless',
    serviceId: 'beauty_braids',
    optionId: 'knotless',
    optionTitle: 'Knotless Braids',
    title: 'Knotless Braids',
    categoryId: 'beauty',
    categoryName: 'Beauty',
    description: 'Summer hair styling and knotless braids.',
    priceValue: 480,
  },
  {
    id: 'garden__lawn',
    serviceId: 'garden',
    optionId: 'lawn',
    optionTitle: 'Lawn Mowing & Outdoor',
    title: 'Lawn Mowing & Outdoor',
    categoryId: 'outdoor',
    categoryName: 'Outdoor',
    description: 'Garden trimming and yard cleanup.',
    priceValue: 260,
  },
];

test('getSouthAfricanContext identifies Southern Hemisphere seasons and SA payday windows', () => {
  // Dec 27 (SAST): summer + payday_window
  const dec27 = getSouthAfricanContext(Date.UTC(2026, 11, 27, 10, 0, 0));
  assert.equal(dec27.season, 'summer');
  assert.equal(dec27.paydayPhase, 'payday_window');
  assert.equal(dec27.isWeekend, true);

  // July 10 (SAST): winter + mid_month_tight
  const jul10 = getSouthAfricanContext(Date.UTC(2026, 6, 10, 13, 0, 0));
  assert.equal(jul10.season, 'winter');
  assert.equal(jul10.paydayPhase, 'mid_month_tight');

  // Sept 15 (SAST): spring + mid_month_pay
  const sep15 = getSouthAfricanContext(Date.UTC(2026, 8, 15, 8, 0, 0));
  assert.equal(sep15.season, 'spring');
  assert.equal(sep15.paydayPhase, 'mid_month_pay');
});

test('recordMlInteraction & rankFeedItems learn from likes, completions, and abandoned bookings', () => {
  const now = Date.UTC(2026, 10, 20, 12, 0, 0);
  let profile = createEmptyMlProfile(now - (10 * 24 * 60 * 60 * 1000));

  // User liked & asked about braids
  profile = recordMlInteraction(profile, {
    type: 'like',
    serviceId: 'beauty_braids',
    optionId: 'knotless',
    categoryId: 'beauty',
    title: 'Knotless Braids',
    priceValue: 480,
    timestampMs: now - (2 * 60 * 60 * 1000),
  });

  // User repeatedly abandoned expensive deep clean, nudging cheaper option in cleaning or other high-intent items
  profile = recordMlInteraction(profile, {
    type: 'draft_abandoned',
    serviceId: 'cleaning',
    optionId: 'deep_clean',
    categoryId: 'cleaning',
    title: 'Deep Home Clean',
    priceValue: 450,
    timestampMs: now - (60 * 60 * 1000),
  });
  profile = recordMlInteraction(profile, {
    type: 'draft_abandoned',
    serviceId: 'cleaning',
    optionId: 'deep_clean',
    categoryId: 'cleaning',
    title: 'Deep Home Clean',
    priceValue: 450,
    timestampMs: now - (30 * 60 * 1000),
  });

  const ranked = rankFeedItems(SAMPLE_ITEMS, profile, {
    nowMs: now,
    explorationJitter: 0,
  });

  assert.equal(ranked.length, 4);
  // Affordable cleaning variation should outrank repeated-abandoned high-price variation
  const quickIdx = ranked.findIndex((i) => i.id === 'cleaning__quick_clean');
  const deepIdx = ranked.findIndex((i) => i.id === 'cleaning__deep_clean');
  assert.ok(quickIdx < deepIdx, 'expected lower-price variation to rank ahead after repeated price abandonment');
});

test('rankFeedItems honors priorityId pinning and prevents >2 consecutive same-service items', () => {
  const sameSvc = [
    { ...SAMPLE_ITEMS[0], id: 'cleaning__1' },
    { ...SAMPLE_ITEMS[1], id: 'cleaning__2' },
    { ...SAMPLE_ITEMS[0], id: 'cleaning__3', optionId: 'o3' },
    { ...SAMPLE_ITEMS[2], id: 'beauty__1' },
  ];
  const ranked = rankFeedItems(sameSvc, null, {
    priorityId: 'cleaning__2',
    explorationJitter: 0,
  });
  assert.equal(ranked[0].id, 'cleaning__2');
  // Ensure no 3 consecutive cleaning slides
  let streak = 0;
  let maxStreak = 0;
  for (const item of ranked) {
    if (item.serviceId === 'cleaning') {
      streak += 1;
      maxStreak = Math.max(maxStreak, streak);
    } else {
      streak = 0;
    }
  }
  assert.ok(maxStreak <= 2, `expected max same-service streak <= 2, got ${maxStreak}`);
});

test('rankWhatsAppServices & buildWhatsAppMlContextDigest personalize carousel order and AI context', () => {
  const now = Date.UTC(2026, 11, 2, 10, 0, 0);
  let profile = createEmptyMlProfile(now - (15 * 24 * 60 * 60 * 1000));
  profile = recordMlInteraction(profile, {
    type: 'booking_completed',
    serviceId: 'garden',
    categoryId: 'outdoor',
    title: 'Lawn Mowing',
    priceValue: 260,
    timestampMs: now - (14 * 24 * 60 * 60 * 1000),
  });
  profile = recordMlInteraction(profile, {
    type: 'draft_abandoned',
    serviceId: 'beauty_braids',
    categoryId: 'beauty',
    title: 'Braids Styling',
    priceValue: 480,
    timestampMs: now - (3 * 60 * 60 * 1000),
  });

  const services = [
    { id: 'cleaning', label: 'Cleaning', categoryId: 'cleaning', options: [{ id: 'std', price: 200 }] },
    { id: 'garden', label: 'Garden Care', categoryId: 'outdoor', options: [{ id: 'lawn', price: 260 }] },
    { id: 'beauty_braids', label: 'Braids Styling', categoryId: 'beauty', options: [{ id: 'knotless', price: 480 }] },
  ];

  const ranked = rankWhatsAppServices(services, profile, { nowMs: now });
  assert.ok(['garden', 'beauty_braids'].includes(ranked[0].id));
  assert.equal(ranked[2].id, 'cleaning');

  const digest = buildWhatsAppMlContextDigest(profile, ranked, now);
  assert.equal(digest.southAfricaContext.season, 'summer');
  assert.equal(digest.southAfricaContext.paydayPhase, 'payday_window');
  assert.equal(digest.recentAbandonedService.id, 'beauty_braids');
  assert.equal(digest.repeatDueService.id, 'garden');
});
