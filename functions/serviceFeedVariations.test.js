'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildLiveServiceFeed,
  expandServiceOptionVariations,
  extractWebFeedQuoteRef,
  validateAndQuoteWebFeedSelection,
  webLockMatchesBookingSelection,
} = require('./serviceFeedVariations');

const haircutCatalog = [
  {
    id: 'haircut',
    categoryId: 'hair_beauty',
    categoryName: 'Hair & Beauty',
    label: 'Haircut',
    description: 'Clean barber cut at your place.',
    active: true,
    approved: true,
    pricing: { basePrice: 120, travelFee: 40 },
    options: [
      {
        id: 'fade_cut',
        title: 'Fade Cut',
        description: 'Crisp skin or taper fade.',
        price: 150,
        imageUrl: 'https://cdn.example.com/fade-base.jpg',
        selectedQuestionIds: ['want_dye'],
      },
    ],
    questionnaire: {
      required: [
        {
          id: 'service_address_target',
          prompt: 'Service address',
          type: 'standard',
          answerType: 'enum',
          options: [{ value: 'saved_home_address', label: 'Saved home address' }],
        },
        {
          id: 'timing_preference',
          prompt: 'When do you need it?',
          type: 'standard',
          answerType: 'enum',
          options: [
            { value: 'now', label: 'Now' },
            { value: 'later', label: 'Later' },
          ],
        },
        {
          id: 'want_dye',
          prompt: 'Do you want dye?',
          type: 'option-specific',
          answerType: 'enum',
          options: [
            { value: 'no', label: 'No' },
            { value: 'yes', label: 'Yes', priceAdder: 20 },
          ],
        },
        {
          id: 'dye_color',
          prompt: 'What color dye?',
          type: 'dependent',
          answerType: 'enum',
          dependencyRule: {
            dependsOnQuestionId: 'want_dye',
            dependsOnOptionValue: 'yes',
            dependsOnOptionValues: ['yes'],
          },
          options: [
            { value: 'blue', label: 'Blue', priceAdder: 80, imageUrl: 'https://cdn.example.com/fade-blue.jpg' },
            { value: 'grey', label: 'Grey', priceAdder: 70 },
            { value: 'yellow', label: 'Yellow', priceAdder: 70 },
            { value: 'burgundy', label: 'Burgundy', priceAdder: 85 },
            { value: 'platinum', label: 'Platinum', priceAdder: 95 },
          ],
        },
      ],
      optional: [
        {
          id: 'barber_notes',
          prompt: 'Extra notes',
          type: 'option-specific',
          answerType: 'text',
        },
      ],
    },
  },
];

test('expands option decision tree into 6 leaf variations (5 colors + 1 no) and excludes logistics/text questions', () => {
  const feed = buildLiveServiceFeed({
    entries: haircutCatalog,
    signalContextByCategory: {
      hair_beauty: { demand: 1, supply: 2 },
    },
    nowMs: new Date('2026-04-14T08:00:00Z').getTime(),
  });

  assert.equal(feed.length, 6);
  const noCard = feed.find((item) => item.structuredAnswers.want_dye === 'no');
  const blueCard = feed.find((item) => item.structuredAnswers.dye_color === 'blue');
  const greyCard = feed.find((item) => item.structuredAnswers.dye_color === 'grey');

  assert.ok(noCard);
  assert.ok(blueCard);
  assert.ok(greyCard);

  // "no" ends branch -> no dye_color key, base 150 + 40 travelFee + 2 bookingFee = 192
  assert.equal(noCard.structuredAnswers.dye_color, undefined);
  assert.equal(noCard.priceValue, 192);
  assert.equal(noCard.priceLabel, 'R192');
  assert.equal(noCard.travelFee, 40);
  assert.equal(noCard.bookingFee, 2);
  assert.equal(noCard.imageUrl, 'https://cdn.example.com/fade-base.jpg');

  // "blue" -> 150 + 20 (yes) + 80 (blue) + 40 (travelFee) + 3 (bookingFee) = 293, uses choice image
  assert.equal(blueCard.title, 'Fade Cut · Blue');
  assert.equal(blueCard.priceValue, 293);
  assert.equal(blueCard.priceLabel, 'R293');
  assert.equal(blueCard.imageUrl, 'https://cdn.example.com/fade-blue.jpg');
  assert.equal(blueCard.answeredQuestions.length, 2);

  // "grey" without choice image falls back to option image, 150 + 20 + 70 + 40 + 3 bookingFee = 283
  assert.equal(greyCard.title, 'Fade Cut · Grey');
  assert.equal(greyCard.priceValue, 283);
  assert.equal(greyCard.imageUrl, 'https://cdn.example.com/fade-base.jpg');
});

test('feed live pricing applies demand/supply multiplier capped 1.35 without scaling travelFee', () => {
  const feed = buildLiveServiceFeed({
    entries: haircutCatalog,
    signalContextByCategory: {
      hair_beauty: { demand: 10, supply: 2 }, // capped at 1.35
    },
    nowMs: new Date('2026-04-14T08:00:00Z').getTime(),
  });

  const blueCard = feed.find((item) => item.structuredAnswers.dye_color === 'blue');
  assert.ok(blueCard);
  // Labor = 150 + 20 + 80 = 250; * 1.35 = 338 + 40 travelFee + 4 bookingFee = 382
  assert.equal(blueCard.demandSupplyMultiplier, 1.35);
  assert.equal(blueCard.subtotal, 338);
  assert.equal(blueCard.travelFee, 40);
  assert.equal(blueCard.bookingFee, 4);
  assert.equal(blueCard.priceValue, 382);
});

test('respects per-option variation cap, includeInFeed toggle, and cycle protection', () => {
  const denseService = {
    id: 'dense',
    categoryId: 'general',
    label: 'Dense Service',
    active: true,
    approved: true,
    pricing: { basePrice: 100 },
    options: [{ id: 'opt1', title: 'Opt 1', price: 100, imageUrl: 'https://cdn.example.com/1.jpg', selectedQuestionIds: ['q1', 'q2', 'q_skip'] }],
    questionnaire: {
      required: [
        {
          id: 'q1',
          prompt: 'Q1',
          type: 'option-specific',
          answerType: 'enum',
          options: Array.from({ length: 6 }, (_, i) => ({ value: `a${i}`, label: `A${i}` })),
        },
        {
          id: 'q2',
          prompt: 'Q2',
          type: 'option-specific',
          answerType: 'enum',
          options: Array.from({ length: 6 }, (_, i) => ({ value: `b${i}`, label: `B${i}` })),
        },
        {
          id: 'q_skip',
          prompt: 'Hidden from feed',
          type: 'option-specific',
          answerType: 'enum',
          includeInFeed: false,
          options: [{ value: 'hidden', label: 'Hidden' }],
        },
      ],
      optional: [],
    },
  };

  const leaves = expandServiceOptionVariations({
    service: denseService,
    selectedOption: denseService.options[0],
    maxVariations: 12,
  });
  assert.equal(leaves.length, 12);
  assert.equal(leaves.every((leaf) => leaf.structuredAnswers.q_skip === undefined), true);
});

test('validateAndQuoteWebFeedSelection validates answers and extract/match web feed locks', () => {
  const validated = validateAndQuoteWebFeedSelection({
    entries: haircutCatalog,
    serviceId: 'haircut',
    selectedOptionId: 'fade_cut',
    structuredAnswers: { want_dye: 'yes', dye_color: 'blue' },
    signalContext: {
      demand: 5,
      supply: 4, // 1.25x
      now: new Date('2026-04-14T08:00:00Z'),
    },
  });

  assert.equal(validated.title, 'Fade Cut · Blue');
  assert.equal(validated.quote.demandSupplyMultiplier, 1.25);
  // 250 * 1.25 = 313 + 40 travelFee + 4 bookingFee = 357
  assert.equal(validated.quote.total, 357);

  const lock = {
    lockCode: 'UNC-7K4M9P',
    serviceId: 'haircut',
    selectedOptionId: 'fade_cut',
    structuredAnswers: { want_dye: 'yes', dye_color: 'blue' },
    expiresAtMs: 50_000,
  };

  assert.equal(
    extractWebFeedQuoteRef('Hi Uncedo, I would like to book Fade Cut · Blue\nLive quote: R357 [Ref: UNC-7K4M9P]'),
    'UNC-7K4M9P',
  );

  assert.deepEqual(
    webLockMatchesBookingSelection({
      lock,
      serviceId: 'haircut',
      selectedOptionId: 'fade_cut',
      answers: { want_dye: 'yes', dye_color: 'blue', service_address_target: 'saved_home_address', timing_preference: 'now' },
      now: 40_000,
    }),
    { matched: true, reason: 'locked' },
  );

  assert.deepEqual(
    webLockMatchesBookingSelection({
      lock,
      serviceId: 'haircut',
      selectedOptionId: 'fade_cut',
      answers: { want_dye: 'yes', dye_color: 'blue', timing_preference: 'later' },
      now: 40_000,
    }),
    { matched: false, reason: 'scheduled-later' },
  );

  assert.deepEqual(
    webLockMatchesBookingSelection({
      lock,
      serviceId: 'haircut',
      selectedOptionId: 'fade_cut',
      answers: { want_dye: 'yes', dye_color: 'blue' },
      now: 60_000,
    }),
    { matched: false, reason: 'expired' },
  );
});

test('persistWebFeedQuoteBatch embeds synchronous wfq ref into whatsappUrl and resolves both fresh and expired locks', async () => {
  const { persistWebFeedQuoteBatch, resolveWebFeedQuoteLock } = require('./serviceFeedVariations');
  const docs = new Map();
  const mockDb = {
    collection: (name) => ({
      doc: (id) => ({
        set: async (data) => {
          docs.set(`${name}/${id}`, data);
        },
        get: async () => ({
          exists: docs.has(`${name}/${id}`),
          data: () => docs.get(`${name}/${id}`),
        }),
      }),
    }),
  };

  const nowMs = new Date('2026-04-14T08:00:00Z').getTime();
  const baseItems = buildLiveServiceFeed({
    entries: haircutCatalog,
    signalContextByCategory: { hair_beauty: { demand: 5, supply: 4 } },
    nowMs,
  });
  const { batchId, items } = await persistWebFeedQuoteBatch({
    db: mockDb,
    items: baseItems,
    signalContextByCategory: { hair_beauty: { demand: 5, supply: 4 } },
    nowMs,
  });

  assert.ok(batchId);
  const blueItem = items.find((item) => item.structuredAnswers.dye_color === 'blue');
  assert.ok(blueItem?.quoteLockRef?.startsWith(`wfq_${batchId}_`));
  const decodedUrl = decodeURIComponent(blueItem.whatsappUrl);
  assert.match(decodedUrl, /found this service on your website/i);
  assert.match(decodedUrl, new RegExp(`\\(Ref: ${blueItem.quoteLockRef}\\)`));
  assert.match(decodedUrl, /Fade Cut · Blue/);
  assert.match(decodedUrl, /Crisp skin or taper fade\./);
  assert.match(decodedUrl, /Website quote: R/);
  assert.doesNotMatch(decodedUrl, /Do you want dye\?|What color dye\?|•/);

  const extractedRef = extractWebFeedQuoteRef(decodedUrl);
  assert.equal(extractedRef, blueItem.quoteLockRef);

  const freshLock = await resolveWebFeedQuoteLock({
    db: mockDb,
    text: decodedUrl,
    nowMs: nowMs + 60_000,
  });
  assert.equal(freshLock.locked, true);
  assert.equal(freshLock.serviceId, 'haircut');
  assert.equal(freshLock.selectedOptionId, 'fade_cut');
  assert.equal(freshLock.title, 'Fade Cut · Blue');
  assert.equal(freshLock.description, 'Crisp skin or taper fade.');
  assert.deepEqual(freshLock.structuredAnswers, { want_dye: 'yes', dye_color: 'blue' });
  assert.equal(freshLock.lockedSignalContext.demand, 5);
  assert.equal(freshLock.lockedSignalContext.supply, 4);

  const expiredLock = await resolveWebFeedQuoteLock({
    db: mockDb,
    text: decodedUrl,
    nowMs: nowMs + (25 * 60 * 1000),
  });
  assert.equal(expiredLock.expired, true);
  assert.equal(expiredLock.lockedSignalContext, null);
  assert.equal(
    webLockMatchesBookingSelection({
      lock: expiredLock,
      serviceId: 'haircut',
      selectedOptionId: 'fade_cut',
      answers: { want_dye: 'yes', dye_color: 'blue' },
      now: nowMs + (25 * 60 * 1000),
    }).reason,
    'expired',
  );
});

test('uses custom feedTitle and feedDescription on question choices and service options while keeping optionTitle and answeredQuestions intact', () => {
  const customCatalog = [
    {
      id: 'haircut',
      categoryId: 'barber',
      categoryName: 'Barber',
      label: 'Haircut',
      description: 'Precision barber cuts.',
      active: true,
      approved: true,
      pricing: { basePrice: 120, travelFee: 35 },
      options: [
        {
          id: 'brush_cut',
          title: 'Brush Cut',
          description: 'Uniform brush cut.',
          feedTitle: 'Classic Brush Cut',
          feedDescription: 'A crisp, even brush cut shaped neatly at your place.',
          price: 120,
          imageUrl: 'https://cdn.example.com/brush-cut.jpg',
          selectedQuestionIds: ['want_dye'],
        },
        {
          id: 'plain_trim',
          title: 'Plain Trim',
          description: 'Quick line-up and trim.',
          feedTitle: 'Sharp Beard & Edge Trim',
          feedDescription: 'A clean, sharp line-up and trim without the wait.',
          price: 90,
          imageUrl: 'https://cdn.example.com/trim.jpg',
          requiresNoOptionSpecificQuestions: true,
        },
      ],
      questionnaire: {
        required: [
          {
            id: 'want_dye',
            prompt: 'Do you want dye?',
            type: 'option-specific',
            answerType: 'enum',
            options: [
              {
                value: 'no',
                label: 'No',
                feedTitle: 'Natural Brush Cut',
                feedDescription: 'A clean brush cut styled fresh with no hair dye.',
              },
              { value: 'yes', label: 'Yes', priceAdder: 20 },
            ],
          },
          {
            id: 'dye_color',
            prompt: 'Color of dye?',
            type: 'dependent',
            answerType: 'enum',
            dependencyRule: {
              dependsOnQuestionId: 'want_dye',
              dependsOnOptionValue: 'yes',
              dependsOnOptionValues: ['yes'],
            },
            options: [
              {
                value: 'black',
                label: 'Black',
                priceAdder: 60,
                feedTitle: 'Black-Dyed Brush Cut',
                feedDescription: 'A brush cut finished with rich black hair dye.',
              },
              {
                value: 'grey',
                label: 'Grey',
                priceAdder: 70,
              },
            ],
          },
        ],
        optional: [],
      },
    },
  ];

  const feed = buildLiveServiceFeed({
    entries: customCatalog,
    signalContextByCategory: { barber: { demand: 1, supply: 2 } },
    nowMs: new Date('2026-04-14T08:00:00Z').getTime(),
  });

  const plainTrim = feed.find((item) => item.optionId === 'plain_trim');
  const noDye = feed.find((item) => item.structuredAnswers.want_dye === 'no');
  const blackDye = feed.find((item) => item.structuredAnswers.dye_color === 'black');
  const greyDye = feed.find((item) => item.structuredAnswers.dye_color === 'grey');

  assert.equal(plainTrim.title, 'Sharp Beard & Edge Trim');
  assert.equal(plainTrim.optionTitle, 'Plain Trim');
  assert.equal(plainTrim.description, 'A clean, sharp line-up and trim without the wait.');

  assert.equal(noDye.title, 'Natural Brush Cut');
  assert.equal(noDye.description, 'A clean brush cut styled fresh with no hair dye.');
  assert.equal(noDye.answeredQuestions.length, 1);

  assert.equal(blackDye.title, 'Black-Dyed Brush Cut');
  assert.equal(blackDye.description, 'A brush cut finished with rich black hair dye.');
  assert.equal(blackDye.optionTitle, 'Brush Cut');
  assert.equal(blackDye.answeredQuestions.length, 2);

  // Without choice-level feed copy, inherits service option's feedDescription and falls back to mechanical title
  assert.equal(greyDye.title, 'Brush Cut · Grey');
  assert.equal(greyDye.description, 'A crisp, even brush cut shaped neatly at your place.');

  const decodedBlackUrl = decodeURIComponent(blackDye.whatsappUrl);
  assert.match(decodedBlackUrl, /found this service on your website/i);
  assert.match(decodedBlackUrl, /Black-Dyed Brush Cut/);
  assert.match(decodedBlackUrl, /A brush cut finished with rich black hair dye\./);
  assert.match(decodedBlackUrl, /Website quote: R/);
  assert.doesNotMatch(decodedBlackUrl, /Do you want dye\?|Color of dye\?|•/);

  assert.equal(
    extractWebFeedQuoteRef('Hi Uncedo, I found this service on your website and would like to book it (Ref: UNC-7K4M9P):'),
    'UNC-7K4M9P',
  );
  assert.equal(
    extractWebFeedQuoteRef('Booking reference UNC-7K4M9P please help'),
    'UNC-7K4M9P',
  );
});

