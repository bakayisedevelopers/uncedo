import test from 'node:test';
import assert from 'node:assert/strict';
import {
  customerPrimaryAddress,
  extractCoordinatesLabel,
  formatCurrencyZar,
  formatRequestStatusLabel,
  resolveHelperAccountMeta,
  resolveHelperAgreementMeta,
  resolveHelperClearanceMeta,
} from './adminFormat.js';

test('customerPrimaryAddress and extractCoordinatesLabel prioritize service location fields cleanly', () => {
  const customer = {
    city: 'Pretoria',
    homeAddress: '12 Oak Ave',
    customerProfile: {
      serviceAddress: '45 Church St, Pretoria',
      serviceLocation: { latitude: -25.7479, longitude: 28.2293 },
    },
  };

  assert.equal(customerPrimaryAddress(customer), '45 Church St, Pretoria');
  assert.equal(extractCoordinatesLabel(customer), '-25.7479, 28.2293');
  assert.equal(customerPrimaryAddress({ city: 'Cape Town' }), 'Cape Town');
  assert.equal(extractCoordinatesLabel({}), '');
});

test('helper compliance and account metadata helpers return accurate states', () => {
  assert.equal(
    resolveHelperAccountMeta({ suspended: true, verificationStatus: 'verified' }).label,
    'Suspended',
  );
  assert.equal(
    resolveHelperAccountMeta({ matchingFrozen: true, verificationStatus: 'verified' }).label,
    'Safety freeze',
  );
  assert.equal(
    resolveHelperAccountMeta({ matchingFrozen: true, verificationStatus: 'verified' }).verified,
    false,
  );
  assert.equal(
    resolveHelperAccountMeta({ suspended: false, verificationStatus: 'verified' }).verified,
    true,
  );

  assert.equal(resolveHelperClearanceMeta({ policeClearanceStatus: 'pending' }).pending, true);
  assert.equal(resolveHelperClearanceMeta({ policeClearanceStatus: 'approved' }).approved, true);
  assert.equal(resolveHelperClearanceMeta({}).label, 'Not submitted');

  assert.equal(
    resolveHelperAgreementMeta({
      activeRole: 'helper',
      agreement: { acceptedVersion: '2.0', requiredVersion: '2.0', currentVersionAccepted: true },
    }).current,
    true,
  );
  assert.equal(
    resolveHelperAgreementMeta({
      activeRole: 'helper',
      agreement: { acceptedVersion: '1.0', requiredVersion: '2.0' },
    }).label,
    'Needs v2.0',
  );
});

test('currency and request status formatters produce readable ZAR values and labels', () => {
  assert.match(formatCurrencyZar(250), /250[.,]00/);
  assert.match(formatCurrencyZar(12550, { minorUnits: true }), /125[.,]50/);
  assert.equal(formatRequestStatusLabel('no_helper_available'), 'No helper found');
  assert.equal(formatRequestStatusLabel('in_progress'), 'In progress');
});
