'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateWebsiteBookingBypass } = require('./websiteBookingBypass');

const sampleService = {
  id: 'hair-braiding',
  label: 'Hair Braiding',
  description: 'Professional home braiding service.',
  options: [
    {
      id: 'straight-back',
      title: 'Straight Back with Curls',
      description: 'Includes price breakdown help and affordable neat finishes.',
    },
  ],
};

const sampleLock = {
  lockCode: 'UNC-7K4M9P',
  serviceId: 'hair-braiding',
  selectedOptionId: 'straight-back',
  selectedOptionTitle: 'Straight Back with Curls',
  title: 'Straight Back with Curls · Pink · Machine Curls',
  description: 'Includes price breakdown help and affordable neat finishes.',
};

test('bypasses AI loop and skips extraction for standard website Book message even when description mentions price or help', () => {
  const text = [
    'Hi Uncedo, I found this service on your website and would like to book it (Ref: UNC-7K4M9P):',
    'Straight Back with Curls · Pink · Machine Curls',
    'Includes price breakdown help and affordable neat finishes.',
    'Website quote: R450 (incl. R35 travel)',
  ].join('\n');

  const result = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text,
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
  });

  assert.equal(result.bypass, true);
  assert.equal(result.isStandardTemplate, true);
  assert.equal(result.skipQuestionnaireExtraction, true);
  assert.equal(result.residualText, '');
});

test('bypasses AI loop for wfq_ batch quote ref message', () => {
  const wfqLock = {
    lockCode: 'wfq_abcd1234_ef567890',
    fullRef: 'wfq_abcd1234_ef567890',
    serviceId: 'hair-braiding',
    selectedOptionId: 'straight-back',
    selectedOptionTitle: 'Straight Back with Curls',
    title: 'Straight Back with Curls',
    description: 'Home braiding service.',
  };
  const text = [
    'Hi Uncedo, I found this service on your website and would like to book it (Ref: wfq_abcd1234_ef567890):',
    'Straight Back with Curls',
    'Home braiding service.',
    'Website quote: R400',
  ].join('\n');

  const result = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text,
    resolvedWebFeedQuote: wfqLock,
    webLockedService: sampleService,
  });

  assert.equal(result.bypass, true);
  assert.equal(result.isStandardTemplate, true);
  assert.equal(result.skipQuestionnaireExtraction, true);
});

test('falls back to AI when reference did not resolve in Firestore (e.g. bare UNC- or fake/order ref)', () => {
  const bareText = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'I typed UNC- by mistake, what does that mean?',
    resolvedWebFeedQuote: null,
    webLockedService: null,
  });
  assert.equal(bareText.bypass, false);

  const unresolvedWfq = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'wfq_ is stuck on my screen',
    resolvedWebFeedQuote: null,
    webLockedService: sampleService,
  });
  assert.equal(unresolvedWfq.bypass, false);
});

test('falls back to AI when resolved ref is paired with a question or non-booking intent', () => {
  const questionResult = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'Hi Uncedo, what is the cancellation status of UNC-7K4M9P?',
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
  });
  assert.equal(questionResult.bypass, false);

  const editedTemplateQuestion = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: [
      'Hi Uncedo, I found this service on your website and would like to book it (Ref: UNC-7K4M9P):',
      'Straight Back with Curls · Pink · Machine Curls',
      'Includes price breakdown help and affordable neat finishes.',
      'Website quote: R450 (incl. R35 travel)',
      'Wait, how much is travel if I live far?',
    ].join('\n'),
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
  });
  assert.equal(editedTemplateQuestion.bypass, false);

  const cancelResult = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'Please cancel UNC-7K4M9P',
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
  });
  assert.equal(cancelResult.bypass, false);
});

test('falls back to AI for free-form ref message while helper relay chat is open', () => {
  const freeFormWhileRelay = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'Tell the helper I looked at UNC-7K4M9P earlier',
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
    hasOpenRelayRequest: true,
  });
  assert.equal(freeFormWhileRelay.bypass, false);
});

test('bypasses AI for short booking phrase with resolved ref and runs extraction only when extra details are provided', () => {
  const bareCode = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'Book UNC-7K4M9P please',
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
  });
  assert.equal(bareCode.bypass, true);
  assert.equal(bareCode.skipQuestionnaireExtraction, true);

  const withAddress = evaluateWebsiteBookingBypass({
    inboundType: 'text',
    text: 'Book UNC-7K4M9P for tomorrow morning at 12 Main Road, Sandton',
    resolvedWebFeedQuote: sampleLock,
    webLockedService: sampleService,
  });
  assert.equal(withAddress.bypass, true);
  assert.equal(withAddress.isStandardTemplate, false);
  assert.equal(withAddress.skipQuestionnaireExtraction, false);
});
