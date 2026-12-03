'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAdminMessageTemplateComponents,
  buildCaseNoticeTemplateComponents,
  buildCashConfirmationTemplateComponents,
  buildHelperOfferTemplateComponents,
  buildOtpTemplateComponents,
  buildServiceOfferTemplateComponents,
  buildServiceUpdateTemplateComponents,
  buildSupportReplyTemplateComponents,
} = require('./templatePayloads');

function bodyValues(components) {
  return components.find((component) => component.type === 'body').parameters.map(({ text }) => text);
}

test('OTP runtime payload supplies one body code parameter and COPY_CODE URL button parameter', () => {
  const components = buildOtpTemplateComponents('123456');
  assert.deepEqual(bodyValues(components), ['123456']);
  assert.deepEqual(components[1], {
    type: 'button',
    sub_type: 'url',
    index: '0',
    parameters: [{ type: 'text', text: '123456' }],
  });
  assert.throws(() => buildOtpTemplateComponents('12345'), /six digit/);
});

test('helper offer runtime payload preserves two body parameters and Accept/Decline payload order', () => {
  const components = buildHelperOfferTemplateComponents({
    serviceSummary: 'Car wash', amountText: 'R250.00', acceptActionId: `wa_${'a'.repeat(64)}`, declineActionId: `wa_${'b'.repeat(64)}`,
  });
  assert.deepEqual(bodyValues(components), ['Car wash', 'R250.00']);
  assert.deepEqual(components.slice(1).map(({ index, parameters }) => [index, parameters[0].payload]), [
    ['0', `wa_offer_accept_wa_${'a'.repeat(64)}`],
    ['1', `wa_offer_decline_wa_${'b'.repeat(64)}`],
  ]);
  assert.throws(() => buildHelperOfferTemplateComponents({ acceptActionId: 'untrusted', declineActionId: 'untrusted' }), /server-created/);
});

test('support reply and shared service update match their one and two body parameter contracts', () => {
  assert.deepEqual(bodyValues(buildSupportReplyTemplateComponents('We have replied to your request.')), ['We have replied to your request.']);
  assert.deepEqual(bodyValues(buildServiceUpdateTemplateComponents({ service: 'Car wash', update: 'Your helper is assigned.' })), ['Car wash', 'Your helper is assigned.']);
});

test('cash confirmation uses request reference then amount and does not add unsupported buttons', () => {
  const components = buildCashConfirmationTemplateComponents({ requestReference: 'REQ-123456', amountText: 'R500.00' });
  assert.deepEqual(bodyValues(components), ['REQ-123456', 'R500.00']);
  assert.equal(components.some((component) => component.type === 'button'), false);
});

test('service offer marketing payload includes image header, 5 body fields, and Book now payload button', () => {
  const components = buildServiceOfferTemplateComponents({
    imageUrl: 'https://uncedo.bakayise.com/sample.jpg',
    campaignIntro: 'Hi Nomsa, enjoy 15% off this month!',
    serviceTitle: 'Knotless Braids (Medium)',
    serviceDescription: 'Installed at your address by a verified stylist.',
    priceText: 'R380.00',
    referenceCode: 'OFFER-8K2M9Q',
    bookPayload: 'wa_offer_book_OFFER-8K2M9Q',
  });
  assert.deepEqual(components[0], {
    type: 'header',
    parameters: [{ type: 'image', image: { link: 'https://uncedo.bakayise.com/sample.jpg' } }],
  });
  assert.deepEqual(bodyValues(components), [
    'Hi Nomsa, enjoy 15% off this month!',
    'Knotless Braids (Medium)',
    'Installed at your address by a verified stylist.',
    'R380.00',
    'OFFER-8K2M9Q',
  ]);
  assert.deepEqual(components[2], {
    type: 'button',
    sub_type: 'quick_reply',
    index: '0',
    parameters: [{ type: 'payload', payload: 'wa_offer_book_OFFER-8K2M9Q' }],
  });
  assert.throws(() => buildServiceOfferTemplateComponents({ imageUrl: 'http://insecure.example/x.jpg', bookPayload: 'x' }), /HTTPS/);
});

test('case notice and admin message payloads support text, image, and document headers', () => {
  const caseComponents = buildCaseNoticeTemplateComponents({
    caseReference: 'CASE-1001',
    caseSubject: 'Safety review',
    statusSummary: 'Matching paused pending Operations review.',
  });
  assert.deepEqual(bodyValues(caseComponents), ['CASE-1001', 'Safety review', 'Matching paused pending Operations review.']);

  const textAdmin = buildAdminMessageTemplateComponents({
    contextLabel: 'Helper follow-up',
    messageText: 'Please share your updated ETA.',
    referenceCode: 'REF-1',
  });
  assert.equal(textAdmin.length, 1);
  assert.deepEqual(bodyValues(textAdmin), ['Helper follow-up', 'Please share your updated ETA.', 'REF-1']);

  const imgAdmin = buildAdminMessageTemplateComponents({
    contextLabel: 'Customer follow-up',
    messageText: 'See attached photo.',
    referenceCode: 'REF-2',
    mediaType: 'image',
    mediaId: 'meta-img-1',
  });
  assert.deepEqual(imgAdmin[0], { type: 'header', parameters: [{ type: 'image', image: { id: 'meta-img-1' } }] });

  const docAdmin = buildAdminMessageTemplateComponents({
    contextLabel: 'Case documentation',
    messageText: 'Review the attached notice.',
    referenceCode: 'REF-3',
    mediaType: 'document',
    mediaId: 'meta-doc-1',
    filename: 'notice.pdf',
  });
  assert.deepEqual(docAdmin[0], { type: 'header', parameters: [{ type: 'document', document: { id: 'meta-doc-1', filename: 'notice.pdf' } }] });

  assert.throws(() => buildAdminMessageTemplateComponents({
    messageText: 'Missing media',
    mediaType: 'image',
  }), /uploaded mediaId/);
});
