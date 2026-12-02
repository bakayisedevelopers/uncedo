'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildTesterArrivalPinWhatsAppText,
  isHelperTester,
  rankEligibleHelpersWithTesterBypass,
  shouldSendTesterArrivalPinWhatsApp,
} = require('./helperTesterMode');

const BANDS = [
  { key: 'within_5km', minKm: 0, maxKm: 5 },
  { key: 'within_10km', minKm: 5, maxKm: 10 },
  { key: 'within_70km', minKm: 10, maxKm: 70 },
];

function simpleHaversineKm(a = {}, b = {}) {
  const lat1 = Number(a.latitude);
  const lon1 = Number(a.longitude);
  const lat2 = Number(b.latitude);
  const lon2 = Number(b.longitude);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function getBand(km) {
  return BANDS.find((band) => km >= band.minKm && km <= band.maxKm) || null;
}

test('isHelperTester only matches explicit truthy isTester flags', () => {
  assert.equal(isHelperTester({ isTester: true }), true);
  assert.equal(isHelperTester({ isTester: 'true' }), true);
  assert.equal(isHelperTester({ isTester: false }), false);
  assert.equal(isHelperTester({}), false);
  assert.equal(isHelperTester(null), false);
});

test('rankEligibleHelpersWithTesterBypass matches cross-continent testers while rejecting non-testers outside 70 km', () => {
  // Lagos, Nigeria customer
  const requestLocation = { latitude: 6.5244, longitude: 3.3792 };
  // Johannesburg, South Africa helpers (~4,500 km away)
  const saLocation = { latitude: -26.2041, longitude: 28.0473 };

  const helpers = [
    { uid: 'normal-far-helper', isTester: false, liveLocation: saLocation },
    { uid: 'tester-sa-helper', isTester: true, liveLocation: saLocation },
  ];

  const queue = rankEligibleHelpersWithTesterBypass({
    eligibleHelpers: helpers,
    requestLocation,
    maxRadiusKm: 70,
    distanceBands: BANDS,
    getLiveLocationSnapshot: (h) => h.liveLocation || null,
    computeDistanceKm: simpleHaversineKm,
    getDispatchDistanceBand: getBand,
    rankHelpersWithFairness: (list) => list.map((h) => h.uid),
  });

  assert.deepEqual(queue, ['tester-sa-helper']);
});

test('rankEligibleHelpersWithTesterBypass prioritizes nearby local helpers ahead of out-of-radius testers', () => {
  const requestLocation = { latitude: -26.2041, longitude: 28.0473 };
  const nearLocation = { latitude: -26.21, longitude: 28.05 };
  const farLocation = { latitude: -33.9249, longitude: 18.4241 }; // Cape Town (~1260 km)

  const helpers = [
    { uid: 'tester-far', isTester: true, liveLocation: farLocation },
    { uid: 'local-helper', isTester: false, liveLocation: nearLocation },
  ];

  const queue = rankEligibleHelpersWithTesterBypass({
    eligibleHelpers: helpers,
    requestLocation,
    maxRadiusKm: 70,
    distanceBands: BANDS,
    getLiveLocationSnapshot: (h) => h.liveLocation || null,
    computeDistanceKm: simpleHaversineKm,
    getDispatchDistanceBand: getBand,
    rankHelpersWithFairness: (list) => list.map((h) => h.uid),
  });

  assert.deepEqual(queue, ['local-helper', 'tester-far']);
});

test('rankEligibleHelpersWithTesterBypass restores 70 km cutoff immediately when isTester is toggled off', () => {
  const requestLocation = { latitude: 6.5244, longitude: 3.3792 };
  const saLocation = { latitude: -26.2041, longitude: 28.0473 };

  const queue = rankEligibleHelpersWithTesterBypass({
    eligibleHelpers: [{ uid: 'former-tester', isTester: false, liveLocation: saLocation }],
    requestLocation,
    maxRadiusKm: 70,
    distanceBands: BANDS,
    getLiveLocationSnapshot: (h) => h.liveLocation || null,
    computeDistanceKm: simpleHaversineKm,
    getDispatchDistanceBand: getBand,
    rankHelpersWithFairness: (list) => list.map((h) => h.uid),
  });

  assert.deepEqual(queue, []);
});

test('tester arrival PIN WhatsApp helper formats clear tester notice only on fresh arrived transition', () => {
  assert.equal(shouldSendTesterArrivalPinWhatsApp({
    status: 'arrived',
    beforeStatus: 'driving',
    assignedHelperIsTester: true,
    arrivalPin: '482910',
  }), true);

  assert.equal(shouldSendTesterArrivalPinWhatsApp({
    status: 'arrived',
    beforeStatus: 'arrived',
    assignedHelperIsTester: true,
    arrivalPin: '482910',
  }), false);

  assert.equal(shouldSendTesterArrivalPinWhatsApp({
    status: 'arrived',
    beforeStatus: 'driving',
    assignedHelperIsTester: false,
    arrivalPin: '482910',
  }), false);

  const text = buildTesterArrivalPinWhatsAppText({
    refPrefix: '[*UNC-104*] ',
    serviceName: 'Car Wash',
    arrivalPin: '482910',
  });
  assert.match(text, /\[\*UNC-104\*\]/);
  assert.match(text, /482910/);
  assert.match(text, /Tester Mode/);
  assert.match(text, /Car Wash/);
});
