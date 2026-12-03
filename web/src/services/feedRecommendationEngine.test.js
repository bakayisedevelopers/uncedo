import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompactWebAffinitiesForLock,
  buildOptionStatKey,
  createEmptyMlProfile,
  getSouthAfricanContext,
  rankFeedItems,
  recordMlInteraction,
} from './feedRecommendationEngine.js';

const REEL_ITEMS = [
  {
    id: 'cleaning__deep',
    serviceId: 'cleaning',
    optionId: 'deep',
    title: 'Deep Home Clean',
    categoryId: 'cleaning',
    categoryName: 'Cleaning',
    description: 'Indoor deep clean.',
    priceValue: 450,
    stats: { likes: 12, shares: 3, asks: 4, bookings: 8 },
  },
  {
    id: 'plumbing__leak',
    serviceId: 'plumbing',
    optionId: 'leak',
    title: 'Leak Repair',
    categoryId: 'plumbing',
    categoryName: 'Plumbing',
    description: 'Tap and pipe leak fix.',
    priceValue: 220,
    stats: { likes: 2, shares: 0, asks: 1, bookings: 1 },
  },
  {
    id: 'laundry__wash_fold',
    serviceId: 'laundry',
    optionId: 'wash_fold',
    title: 'Wash & Fold Laundry',
    categoryId: 'laundry',
    categoryName: 'Laundry',
    description: 'Doorstep wash and fold laundry.',
    priceValue: 180,
    stats: { likes: 1, shares: 0, asks: 0, bookings: 0 },
  },
];

test('buildOptionStatKey normalizes service, option, and variation identifiers', () => {
  assert.equal(buildOptionStatKey('Home Cleaning', 'Deep Clean!'), 'home_cleaning__deep_clean');
  assert.equal(buildOptionStatKey('Home Cleaning', 'Deep Clean!', 'base'), 'home_cleaning__deep_clean');
  assert.equal(buildOptionStatKey('Home Cleaning', 'Deep Clean!', 'f405a1bebf'), 'home_cleaning__deep_clean__f405a1bebf');
  assert.equal(buildOptionStatKey('plumbing', ''), 'plumbing__default');
});

test('web ML engine ranks interacted services higher and respects South African context', () => {
  const now = Date.UTC(2026, 6, 10, 11, 0, 0); // July 10 -> winter, mid_month_tight
  const sa = getSouthAfricanContext(now);
  assert.equal(sa.season, 'winter');
  assert.equal(sa.paydayPhase, 'mid_month_tight');

  let profile = createEmptyMlProfile(now - 3600_000);
  profile = recordMlInteraction(profile, {
    type: 'share',
    serviceId: 'laundry',
    optionId: 'wash_fold',
    categoryId: 'laundry',
    title: 'Wash & Fold Laundry',
    priceValue: 180,
    timestampMs: now - 120_000,
  });
  profile = recordMlInteraction(profile, {
    type: 'ask',
    serviceId: 'laundry',
    optionId: 'wash_fold',
    categoryId: 'laundry',
    title: 'Wash & Fold Laundry',
    message: 'How much for pickup?',
    priceValue: 180,
    timestampMs: now - 60_000,
  });

  const ranked = rankFeedItems(REEL_ITEMS, profile, { nowMs: now, explorationJitter: 0 });
  assert.equal(ranked[0].id, 'laundry__wash_fold');

  const compact = buildCompactWebAffinitiesForLock(profile, now);
  assert.ok(compact.serviceScores.laundry > 0);
});
