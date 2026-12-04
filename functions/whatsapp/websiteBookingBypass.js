'use strict';

const { isPriceQuestion } = require('./servicePresentation');

const STANDARD_WEBSITE_INTRO_RE = /^\s*hi\s+uncedo,?\s+i\s+found\s+this\s+service\s+on\s+(?:your|the)\s+website\s+and\s+would\s+like\s+to\s+book\s+it(?:\s*[\[(]?\s*(?:Ref|Reference(?:\s+(?:code|number))?)\s*[:#-]?\s*[A-Za-z0-9_-]+\s*[\])]?)?\s*:?\s*/i;
const WEBSITE_QUOTE_LINE_RE = /^Website quote\s*:\s*(?:R\s*\d[\d,.]*(?:\s*ZAR)?(?:\s*\(incl\.\s*R\s*\d[\d,.]*\s*travel\))?|Quote in WhatsApp)\.?$/i;
const REF_WRAPPER_LINE_RE = /^[\[(]?\s*(?:Ref|Reference(?:\s+(?:code|number))?)\s*[:#-]?\s*(?:UNC-[A-Z0-9]{4,12}|wfq_[a-z0-9]{6,24}_[a-z0-9]{6,24})\s*[\])]?\.?$/i;
const NON_BOOKING_INTENT_RE = /\b(?:cancel|cancellation|status|pay|payment|paid|refund|receipt|history|question|questions|ask|asking|what\s+is|tell\s+me|info|information|details|more\s+info|learn\s+more|why|when|where|how\s+much|price|pricing|cost|costs|problem|issue|bug|error|broken|help|support|human|agent|complaint|rude|speak\s+to)\b/i;
const EXPLICIT_BOOKING_INTENT_RE = /\b(?:book|booking|schedule|order|request|reserve|appointment|set\s+it\s+up|go\s+ahead|sign\s+me\s+up|want\s+this|need\s+this|like\s+this)\b/i;
const SIMPLE_BOOKING_FILLER_RE = /^(?:hi|hello|hey|please|i\s+would\s+like\s+to|i['’]?d\s+like\s+to|i\s+want\s+to|want\s+to|would\s+like\s+to|book|booking|this|it|service|for\s+me|now|thanks|thank\s+you|[.,!:;])+$/i;

function normalizeTextForMatch(value = '') {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function escapeRegExp(value = '') {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectKnownTemplateStrings(resolvedWebFeedQuote = null, webLockedService = null) {
  const candidates = new Set();
  const push = (val) => {
    const normalized = normalizeTextForMatch(val);
    if (normalized) candidates.add(normalized);
  };

  if (resolvedWebFeedQuote && typeof resolvedWebFeedQuote === 'object') {
    push(resolvedWebFeedQuote.title);
    push(resolvedWebFeedQuote.selectedOptionTitle);
    push(resolvedWebFeedQuote.description);
    push(resolvedWebFeedQuote.lockCode);
    push(resolvedWebFeedQuote.fullRef);
  }
  if (webLockedService && typeof webLockedService === 'object') {
    push(webLockedService.label);
    push(webLockedService.description);
    const lockOptId = String(resolvedWebFeedQuote?.selectedOptionId || '').trim().toLowerCase();
    const options = Array.isArray(webLockedService.options) ? webLockedService.options : [];
    for (const option of options) {
      if (!option || typeof option !== 'object') continue;
      if (!lockOptId || String(option.id || '').trim().toLowerCase() === lockOptId) {
        push(option.title);
        push(option.description);
        push(option.feedTitle);
        push(option.feedDescription);
      }
    }
  }
  return candidates;
}

function stripReferenceToken(line = '', resolvedWebFeedQuote = null) {
  let out = String(line || '').trim();
  const refs = [
    resolvedWebFeedQuote?.lockCode,
    resolvedWebFeedQuote?.fullRef,
  ]
    .map((val) => String(val || '').trim())
    .filter(Boolean);

  for (const ref of refs) {
    const wrapped = new RegExp(`[\\[(]?\\b(?:Ref|Reference(?:\\s+(?:code|number))?)\\s*[:#-]?\\s*${escapeRegExp(ref)}\\b[\\])]?`, 'gi');
    out = out.replace(wrapped, ' ');
    const bare = new RegExp(`\\b${escapeRegExp(ref)}\\b`, 'gi');
    out = out.replace(bare, ' ');
  }
  out = out.replace(/[\[(]?\b(?:Ref|Reference(?:\s+(?:code|number))?)\s*[:#-]?\s*(?:UNC-[A-Z0-9]{4,12}|wfq_[a-z0-9]{6,24}_[a-z0-9]{6,24})\b[\])]?/gi, ' ');
  return out.replace(/^[:\-–—.,\s]+|[:\-–—.,\s]+$/g, '').replace(/\s+/g, ' ').trim();
}

function extractWebsiteBookingResidual({ text = '', resolvedWebFeedQuote = null, webLockedService = null } = {}) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  const rawLines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  const templateStrings = collectKnownTemplateStrings(resolvedWebFeedQuote, webLockedService);

  let hasStandardIntro = false;
  const residualLines = [];

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    let line = rawLines[idx];
    if (idx === 0 && STANDARD_WEBSITE_INTRO_RE.test(line)) {
      hasStandardIntro = true;
      line = line.replace(STANDARD_WEBSITE_INTRO_RE, '').trim();
      if (!line) continue;
    }

    if (WEBSITE_QUOTE_LINE_RE.test(line)) {
      continue;
    }
    if (REF_WRAPPER_LINE_RE.test(line)) {
      continue;
    }

    const normalizedLine = normalizeTextForMatch(line);
    if (normalizedLine && templateStrings.has(normalizedLine)) {
      continue;
    }

    const strippedOfRef = stripReferenceToken(line, resolvedWebFeedQuote);
    if (!strippedOfRef) {
      continue;
    }
    const normalizedStripped = normalizeTextForMatch(strippedOfRef);
    if (normalizedStripped && templateStrings.has(normalizedStripped)) {
      continue;
    }
    residualLines.push(strippedOfRef);
  }

  let residualText = residualLines.join(' ').replace(/\s+/g, ' ').trim();
  const normalizedJoined = normalizeTextForMatch(residualText);
  if (normalizedJoined && templateStrings.has(normalizedJoined)) {
    residualText = '';
  }

  return {
    hasStandardIntro,
    residualText,
    isStandardTemplate: hasStandardIntro && residualText.length === 0,
  };
}

function isSimpleBookingFiller(text = '') {
  const clean = String(text || '').trim();
  if (!clean) return true;
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length > 10) return false;
  return tokens.every((token) => SIMPLE_BOOKING_FILLER_RE.test(token));
}

function evaluateWebsiteBookingBypass({
  inboundType = 'text',
  text = '',
  hasActionChoice = false,
  resolvedWebFeedQuote = null,
  webLockedService = null,
  isLearnMoreAction = false,
  hasOpenRelayRequest = false,
} = {}) {
  const cleanText = String(text || '').trim();
  if (
    inboundType !== 'text'
    || hasActionChoice === true
    || isLearnMoreAction === true
    || !resolvedWebFeedQuote
    || typeof resolvedWebFeedQuote !== 'object'
    || !webLockedService
    || !webLockedService.id
  ) {
    return {
      bypass: false,
      isStandardTemplate: false,
      skipQuestionnaireExtraction: false,
      residualText: cleanText,
      reason: 'precondition_failed',
    };
  }

  const quoteServiceId = String(resolvedWebFeedQuote.serviceId || '').trim().toLowerCase();
  const lockedServiceId = String(webLockedService.id || '').trim().toLowerCase();
  if (!quoteServiceId || quoteServiceId !== lockedServiceId) {
    return {
      bypass: false,
      isStandardTemplate: false,
      skipQuestionnaireExtraction: false,
      residualText: cleanText,
      reason: 'service_mismatch',
    };
  }

  const { hasStandardIntro, residualText, isStandardTemplate } = extractWebsiteBookingResidual({
    text: cleanText,
    resolvedWebFeedQuote,
    webLockedService,
  });

  if (isStandardTemplate) {
    return {
      bypass: true,
      isStandardTemplate: true,
      skipQuestionnaireExtraction: true,
      residualText: '',
      reason: 'standard_website_template',
    };
  }

  if (hasOpenRelayRequest === true) {
    return {
      bypass: false,
      isStandardTemplate: false,
      skipQuestionnaireExtraction: false,
      residualText,
      reason: 'open_relay_context',
    };
  }

  if (/\?/.test(residualText) || NON_BOOKING_INTENT_RE.test(residualText) || isPriceQuestion(residualText)) {
    return {
      bypass: false,
      isStandardTemplate: false,
      skipQuestionnaireExtraction: false,
      residualText,
      reason: 'non_booking_or_question',
    };
  }

  const wordCount = residualText ? residualText.split(/\s+/).filter(Boolean).length : 0;
  if (!hasStandardIntro && wordCount > 12 && !EXPLICIT_BOOKING_INTENT_RE.test(residualText)) {
    return {
      bypass: false,
      isStandardTemplate: false,
      skipQuestionnaireExtraction: false,
      residualText,
      reason: 'long_ambiguous_message',
    };
  }

  const fillerOnly = isSimpleBookingFiller(residualText);
  return {
    bypass: true,
    isStandardTemplate: false,
    skipQuestionnaireExtraction: fillerOnly,
    residualText,
    reason: fillerOnly ? 'direct_ref_booking' : 'ref_with_booking_details',
  };
}

module.exports = {
  evaluateWebsiteBookingBypass,
  extractWebsiteBookingResidual,
};
