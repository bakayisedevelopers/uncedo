export const WEB_APP_BASE_URL = 'https://uncedo.bakayise.com';

export const LEGAL_URLS = {
  terms: `${WEB_APP_BASE_URL}/terms`,
  privacy: `${WEB_APP_BASE_URL}/privacy-policy`,
  payment: `${WEB_APP_BASE_URL}/payment-pricing-policy`,
  refund: `${WEB_APP_BASE_URL}/refund-policy`,
  dataVoice: `${WEB_APP_BASE_URL}/data-voice-policy`,
  bakayisePrivacy: 'https://bakayise.com/privacy',
  bakayiseTerms: 'https://bakayise.com/terms',
  bakayiseDataManagement: 'https://bakayise.com/data-deletion',
};

export const LEGAL_LINKS = [
  { href: LEGAL_URLS.terms, label: 'Terms of Service' },
  { href: LEGAL_URLS.privacy, label: 'Privacy Policy' },
  { href: LEGAL_URLS.payment, label: 'Payment Policy' },
  { href: LEGAL_URLS.refund, label: 'Refund Policy' },
  { href: LEGAL_URLS.dataVoice, label: 'Data and Voice Policy' },
  { href: LEGAL_URLS.bakayisePrivacy, label: 'Bakayise Privacy Policy' },
  { href: LEGAL_URLS.bakayiseTerms, label: 'Bakayise Terms of Use' },
  { href: LEGAL_URLS.bakayiseDataManagement, label: 'Bakayise Privacy Requests & Data Management' },
];
