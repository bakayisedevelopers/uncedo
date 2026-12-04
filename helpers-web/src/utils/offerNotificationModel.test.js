import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOfferNotificationPayload,
  extractOfferDetails,
  resolveOfferDisplayMeta,
  resolveOfferPaymentType,
} from './offerNotificationModel.js';

test('extracts reel title, reel description, and tools/consumables kit for overlay and browser notifications', () => {
  const offer = {
    id: 'req_123',
    title: 'Deep Home Cleaning',
    reelTitle: 'Sparkling 3-Bedroom Deep Home Reset',
    reelDescription: 'Full kitchen, bathroom, and floor deep clean with degreaser finish.',
    requiredTools: ['Microfiber mops', 'Vacuum cleaner'],
    requiredConsumables: ['Heavy-duty degreaser', 'Disinfectant spray'],
    description: 'Deep Home Cleaning',
    customerName: 'Nomsa Dlamini',
    area: 'Sandton, Johannesburg',
    payoutEstimate: 425,
    preSelectedPaymentType: 'card',
    timingPreference: 'now',
    structuredAnswers: {
      bedrooms: '3',
      cleaning_level: 'deep_clean',
      travel_distance_km: '4.2',
    },
    notes: 'Please bring oven cleaner.',
    offerToken: 'tok_abc',
    offerRevision: 2,
    offerExpiresAt: 2095000,
    lastOfferAt: 1975000,
  };

  assert.equal(resolveOfferPaymentType(offer), 'card');
  const meta = resolveOfferDisplayMeta(offer);
  assert.equal(meta.offerTitle, 'Sparkling 3-Bedroom Deep Home Reset');
  const details = extractOfferDetails(offer, meta.offerTitle);
  assert.equal(details.summaryText, 'Full kitchen, bathroom, and floor deep clean with degreaser finish.');
  assert.deepEqual(details.requiredTools, ['Microfiber mops', 'Vacuum cleaner']);
  assert.deepEqual(details.requiredConsumables, ['Heavy-duty degreaser', 'Disinfectant spray']);
  assert.deepEqual(details.answerRows, []);
  assert.equal(details.noteText, 'Please bring oven cleaner.');

  const payload = buildOfferNotificationPayload(offer, {
    canRespond: true,
    origin: 'https://helpers.bakayise.com',
    nowMs: 1975000,
  });

  assert.equal(payload.title, 'New Job Offer · Sparkling 3-Bedroom Deep Home Reset (R425.00)');
  assert.match(payload.body, /Nomsa Dlamini \| Sandton, Johannesburg/);
  assert.match(payload.body, /Payment: Card · Timing: Now · 120s window/);
  assert.match(payload.body, /Full kitchen, bathroom, and floor deep clean/);
  assert.match(payload.body, /Tools: Microfiber mops, Vacuum cleaner/);
  assert.match(payload.body, /Consumables: Heavy-duty degreaser, Disinfectant spray/);
  assert.match(payload.body, /Notes: Please bring oven cleaner\./);
  assert.doesNotMatch(payload.body, /Bedrooms:/);
  assert.deepEqual(payload.actions, [
    { action: 'accept', title: 'Accept' },
    { action: 'decline', title: 'Decline' },
  ]);
  assert.equal(
    payload.data.acceptPath,
    '/home?offerId=req_123&offerAction=accept&offerToken=tok_abc&offerRevision=2',
  );
  assert.equal(
    payload.data.focusPath,
    '/home?offerId=req_123&offerAction=view&offerToken=tok_abc&offerRevision=2',
  );
  assert.equal(
    payload.data.declinePath,
    '/home?offerId=req_123&offerAction=decline&offerToken=tok_abc&offerRevision=2',
  );
});

test('falls back to catalog service option and variation kit when older request lacks snapshot fields', () => {
  const legacyRequest = {
    id: 'req_legacy',
    serviceIds: ['hair_braiding'],
    selectedOptionId: 'straight_back',
    structuredAnswers: { finish: 'pink_curls' },
  };
  const catalog = [
    {
      id: 'hair_braiding',
      label: 'Hair Braiding',
      requiredTools: ['Rat-tail comb'],
      options: [
        {
          id: 'straight_back',
          title: 'Straight Back',
          feedTitle: 'Neat Straight Back',
          feedDescription: 'Neat cornrows.',
          requiredConsumables: ['Braiding gel'],
        },
      ],
      questionnaire: {
        required: [
          {
            id: 'finish',
            options: [
              {
                value: 'pink_curls',
                feedTitle: 'Pink Straight Back with Curls',
                feedDescription: 'Pink straight back braids finished with soft barrel curls.',
                requiredTools: ['Curling tong'],
                requiredConsumables: ['Pink braiding hairpiece'],
              },
            ],
          },
        ],
        optional: [],
      },
    },
  ];

  const meta = resolveOfferDisplayMeta(legacyRequest, catalog);
  assert.equal(meta.offerTitle, 'Pink Straight Back with Curls');
  assert.equal(meta.reelDescription, 'Pink straight back braids finished with soft barrel curls.');
  assert.deepEqual(meta.requiredTools, ['Rat-tail comb', 'Curling tong']);
  assert.deepEqual(meta.requiredConsumables, ['Braiding gel', 'Pink braiding hairpiece']);
});

test('omits accept action when helper cannot respond and marks busy fallback destination', () => {
  const offer = {
    id: 'req_busy',
    serviceSummary: 'Lawn Mowing',
    customerName: 'Thabo Mokoena',
    area: 'Midrand',
    payoutEstimate: 180,
    paymentMethod: 'cash',
    offerType: 'busy_helper_fallback',
    offerToken: 'tok_busy',
    offerRevision: 1,
  };

  const payload = buildOfferNotificationPayload(offer, {
    canRespond: false,
    nowMs: 1000,
  });

  assert.equal(payload.title, 'Next Job Offer · Lawn Mowing (R180.00)');
  assert.match(payload.body, /Payment: Cash · Timing: After current job/);
  assert.deepEqual(payload.actions, [{ action: 'decline', title: 'Decline' }]);
  assert.equal(
    payload.data.acceptPath,
    '/home?offerId=req_busy&offerAction=accept&offerToken=tok_busy&offerRevision=1',
  );
});

