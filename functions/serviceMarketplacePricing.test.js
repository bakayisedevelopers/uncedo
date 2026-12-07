'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isServiceCardPaymentEnabled,
  normalizeServiceCatalogEntry,
} = require('./serviceMarketplacePricing');

test('normalizeServiceCatalogEntry defaults cardPaymentEnabled to true and respects explicit values', () => {
  const unsetEntry = normalizeServiceCatalogEntry({ id: 'svc_default', label: 'Default Service' });
  assert.equal(unsetEntry.cardPaymentEnabled, true);

  const disabledBool = normalizeServiceCatalogEntry({
    id: 'svc_cash_only',
    label: 'Cash Only Service',
    cardPaymentEnabled: false,
  });
  assert.equal(disabledBool.cardPaymentEnabled, false);

  const disabledString = normalizeServiceCatalogEntry({
    id: 'svc_cash_str',
    label: 'Cash String Service',
    cardPaymentEnabled: 'false',
  });
  assert.equal(disabledString.cardPaymentEnabled, false);

  const enabledBool = normalizeServiceCatalogEntry({
    id: 'svc_card_ok',
    label: 'Card Enabled Service',
    cardPaymentEnabled: true,
  });
  assert.equal(enabledBool.cardPaymentEnabled, true);
});

test('isServiceCardPaymentEnabled resolves package, serviceIds, and request payloads accurately', () => {
  const catalogEntries = [
    normalizeServiceCatalogEntry({ id: 'cash_wash', label: 'Cash Wash', cardPaymentEnabled: false }),
    normalizeServiceCatalogEntry({ id: 'card_wash', label: 'Card Wash', cardPaymentEnabled: true }),
    normalizeServiceCatalogEntry({ id: 'bundle_cash', label: 'Cash Bundle', cardPaymentEnabled: false }),
  ];

  assert.equal(
    isServiceCardPaymentEnabled({
      service: catalogEntries[0],
      catalogEntries,
    }),
    false,
  );
  assert.equal(
    isServiceCardPaymentEnabled({
      service: catalogEntries[1],
      catalogEntries,
    }),
    true,
  );
  assert.equal(
    isServiceCardPaymentEnabled({
      catalogEntries,
      selectedPackageId: 'bundle_cash',
      serviceIds: ['card_wash'],
    }),
    false,
  );
  assert.equal(
    isServiceCardPaymentEnabled({
      catalogEntries,
      serviceIds: ['card_wash', 'cash_wash'],
    }),
    false,
  );
  assert.equal(
    isServiceCardPaymentEnabled({
      catalogEntries,
      request: { serviceId: 'cash_wash' },
    }),
    false,
  );
  assert.equal(
    isServiceCardPaymentEnabled({
      catalogEntries,
      request: { requestPayload: { serviceIds: ['card_wash'] } },
    }),
    true,
  );
  assert.equal(
    isServiceCardPaymentEnabled({
      catalogEntries,
      selectedPackageId: 'unknown_service',
    }),
    true,
  );
});
