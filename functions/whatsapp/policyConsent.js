'use strict';

const WHATSAPP_POLICY_URLS = Object.freeze({
  terms: 'https://uncedo.bakayise.com/terms',
  privacy: 'https://uncedo.bakayise.com/privacy-policy',
  bakayisePrivacy: 'https://bakayise.com/privacy',
  bakayiseTerms: 'https://bakayise.com/terms',
  bakayiseDataManagement: 'https://bakayise.com/data-deletion',
});
// Increment this after the published policy content changes so prior
// acknowledgements are not silently treated as acceptance of new terms.
const WHATSAPP_POLICY_ACCEPTANCE_VERSION = 'uncedo-whatsapp-policies-2026-12-bakayise';

function hasCurrentWhatsAppPolicyAcceptance(conversation = {}) {
  return Number(conversation.whatsappPolicyAcceptedAtMs || 0) > 0
    && String(conversation.whatsappPolicyAcceptedVersion || '') === WHATSAPP_POLICY_ACCEPTANCE_VERSION;
}

function buildWhatsAppPolicyConsent(preferredName = '') {
  const name = String(preferredName || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 50);
  const text = [
    `Hi ${name ? `*${name}*` : 'there'}, welcome to *Uncedo*! Before we get started, please take a moment to review our policies:`,
    `*Terms and Conditions:* ${WHATSAPP_POLICY_URLS.terms}`,
    `*Privacy Policy:* ${WHATSAPP_POLICY_URLS.privacy}`,
    '*Uncedo is a product of Bakayise. Your Uncedo account and profile details are held and managed by Bakayise to provide the service. Your personal information remains protected by POPIA and your privacy rights.*',
    `*Bakayise Privacy Policy:* ${WHATSAPP_POLICY_URLS.bakayisePrivacy}`,
    `*Bakayise Terms of Use:* ${WHATSAPP_POLICY_URLS.bakayiseTerms}`,
    `*Privacy requests and data management:* ${WHATSAPP_POLICY_URLS.bakayiseDataManagement}`,
    'Tap *Agree* to accept these policies and continue, or *No thanks* to stop here.',
  ].join('\n');

  return {
    text,
    interactive: {
      type: 'button',
      body: { text },
      action: {
        buttons: [
          { type: 'reply', reply: { id: 'wa_ai_consent_yes', title: 'Agree' } },
          { type: 'reply', reply: { id: 'wa_ai_consent_no', title: 'No thanks' } },
        ],
      },
    },
  };
}

module.exports = {
  WHATSAPP_POLICY_ACCEPTANCE_VERSION,
  WHATSAPP_POLICY_URLS,
  buildWhatsAppPolicyConsent,
  hasCurrentWhatsAppPolicyAcceptance,
};
