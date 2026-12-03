'use strict';

function textParameter(value, maxLength = 1024) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
  if (!text) throw new Error('WhatsApp template text parameters must not be empty.');
  return { type: 'text', text };
}

function body(parameters) {
  return [{ type: 'body', parameters }];
}

function buildOtpTemplateComponents(code) {
  if (!/^\d{6}$/.test(String(code || ''))) throw new Error('WhatsApp OTP template requires a six digit code.');
  const otpParam = textParameter(code, 6);
  return [
    ...body([otpParam]),
    { type: 'button', sub_type: 'url', index: '0', parameters: [otpParam] },
  ];
}

function buildHelperOfferTemplateComponents({ serviceSummary, amountText, acceptActionId, declineActionId } = {}) {
  if (!/^wa_[a-f0-9]{64}$/i.test(String(acceptActionId || '')) || !/^wa_[a-f0-9]{64}$/i.test(String(declineActionId || ''))) {
    throw new Error('WhatsApp helper offer actions require valid server-created action references.');
  }
  return [
    ...body([textParameter(serviceSummary, 500), textParameter(amountText, 80)]),
    { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: `wa_offer_accept_${acceptActionId}` }] },
    { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: `wa_offer_decline_${declineActionId}` }] },
  ];
}

function buildSupportReplyTemplateComponents(replyText) {
  return body([textParameter(replyText, 1024)]);
}

function buildServiceUpdateTemplateComponents({ service, update } = {}) {
  return body([textParameter(service, 180), textParameter(update, 240)]);
}

function buildCashConfirmationTemplateComponents({ requestReference, amountText } = {}) {
  return body([textParameter(requestReference, 128), textParameter(amountText, 80)]);
}

function buildServiceOfferTemplateComponents({
  imageUrl = '',
  mediaId = '',
  campaignIntro,
  serviceTitle,
  serviceDescription,
  priceText,
  referenceCode,
  bookPayload,
} = {}) {
  const safeImageUrl = String(imageUrl || '').trim();
  const safeMediaId = String(mediaId || '').trim();
  if (!safeMediaId && !/^https:\/\/.+/i.test(safeImageUrl)) {
    throw new Error('WhatsApp marketing offer template requires an HTTPS imageUrl or uploaded mediaId.');
  }
  const safeBookPayload = String(bookPayload || '').trim();
  if (!safeBookPayload || safeBookPayload.length > 256) {
    throw new Error('WhatsApp marketing offer template requires a bookPayload (1-256 chars).');
  }
  const imageParam = safeMediaId ? { type: 'image', image: { id: safeMediaId } } : { type: 'image', image: { link: safeImageUrl } };
  return [
    { type: 'header', parameters: [imageParam] },
    ...body([
      textParameter(campaignIntro, 240),
      textParameter(serviceTitle, 140),
      textParameter(serviceDescription, 420),
      textParameter(priceText, 80),
      textParameter(referenceCode, 64),
    ]),
    { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: safeBookPayload }] },
  ];
}

function buildCaseNoticeTemplateComponents({
  caseReference,
  caseSubject,
  statusSummary,
} = {}) {
  return body([
    textParameter(caseReference, 120),
    textParameter(caseSubject, 200),
    textParameter(statusSummary, 900),
  ]);
}

function buildAdminMessageTemplateComponents({
  contextLabel = 'Operations update',
  messageText,
  referenceCode = 'UNCEDO-OPS',
  mediaType = 'text',
  mediaId = '',
  mediaUrl = '',
  filename = '',
} = {}) {
  const kind = String(mediaType || 'text').trim().toLowerCase();
  const safeMediaId = String(mediaId || '').trim();
  const safeMediaUrl = String(mediaUrl || '').trim();
  const safeFilename = String(filename || 'attachment.pdf').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  const bodyComponents = body([
    textParameter(contextLabel, 140),
    textParameter(messageText, 900),
    textParameter(referenceCode, 120),
  ]);

  if (kind === 'text' || !kind) {
    return bodyComponents;
  }
  if (!safeMediaId && !/^https:\/\/.+/i.test(safeMediaUrl)) {
    throw new Error('WhatsApp admin media template requires an uploaded mediaId or HTTPS mediaUrl.');
  }
  if (kind === 'image') {
    const imageParam = safeMediaId
      ? { type: 'image', image: { id: safeMediaId } }
      : { type: 'image', image: { link: safeMediaUrl } };
    return [{ type: 'header', parameters: [imageParam] }, ...bodyComponents];
  }
  if (kind === 'document') {
    const docParam = safeMediaId
      ? { type: 'document', document: { id: safeMediaId, filename: safeFilename } }
      : { type: 'document', document: { link: safeMediaUrl, filename: safeFilename } };
    return [{ type: 'header', parameters: [docParam] }, ...bodyComponents];
  }
  throw new Error('Unsupported admin message template media type.');
}

module.exports = {
  buildAdminMessageTemplateComponents,
  buildCaseNoticeTemplateComponents,
  buildCashConfirmationTemplateComponents,
  buildHelperOfferTemplateComponents,
  buildOtpTemplateComponents,
  buildServiceOfferTemplateComponents,
  buildServiceUpdateTemplateComponents,
  buildSupportReplyTemplateComponents,
};
