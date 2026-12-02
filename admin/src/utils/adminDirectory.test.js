import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachWhatsAppAccountMeta,
  buildCustomerDirectory,
  buildWhatsAppMaps,
  isStrictCustomerProfile,
  isStrictHelperProfile,
  matchCustomerRequests,
  normalizeWhatsAppPhone,
} from './adminDirectory.js';

test('normalizeWhatsAppPhone converts international digits and E.164 values', () => {
  assert.equal(normalizeWhatsAppPhone('+27821234567'), '+27821234567');
  assert.equal(normalizeWhatsAppPhone('27 82 123 4567'), '+27821234567');
  assert.equal(normalizeWhatsAppPhone('invalid'), '');
});

test('buildCustomerDirectory excludes helpers and admins while including WhatsApp guests', () => {
  const customers = buildCustomerDirectory({
    userDocs: [
      { id: 'cust-linked', role: 'customer', fullName: 'Thabo Mokoena', whatsappPhoneNumber: '+27820001111', wallet: { balance: 120 } },
      { id: 'cust-unlinked', role: 'customer', fullName: 'Naledi Sithole', phoneNumber: '+27820002222' },
      { id: 'helper-with-wallet', role: 'helper', fullName: 'Sipho Helper', wallet: { balance: 45 }, agreement: { acceptedVersion: '2.0' } },
      { id: 'dual-role-helper', role: 'customer', roles: ['customer', 'helper'], fullName: 'Dual Helper' },
      { id: 'admin-with-wallet', role: 'admin', fullName: 'Admin User', wallet: { balance: 0 }, customerProfile: { serviceAddress: 'HQ' } },
      { id: 'guest_id-guest-1', fullName: 'Lindiwe Guest', wallet: { balance: -35 } },
    ],
    whatsappIdentities: [
      {
        id: 'id-linked-cust',
        waId: '27820001111',
        whatsappPhoneNumber: '+27820001111',
        linkedFirebaseUid: 'cust-linked',
        guestPrincipalId: 'guest_id-linked-cust',
        verifiedAt: '2026-10-01T10:00:00Z',
        role: 'customer',
      },
      {
        id: 'id-guest-1',
        waId: '27829998888',
        guestPrincipalId: 'guest_id-guest-1',
        preferredName: 'Lindiwe',
        profileName: 'Lindiwe WA',
        role: 'customer',
        lastSeenAtMs: 1730000000000,
      },
      {
        id: 'id-helper-1',
        waId: '27827776666',
        whatsappPhoneNumber: '+27827776666',
        linkedFirebaseUid: 'helper-with-wallet',
        verifiedAt: '2026-10-02T10:00:00Z',
        role: 'helper',
      },
      {
        id: 'id-prospective-helper',
        waId: '27825554444',
        guestPrincipalId: 'guest_id-prospective-helper',
        role: null,
      },
    ],
    whatsappUserLinks: [
      { id: 'cust-linked', uid: 'cust-linked', identityId: 'id-linked-cust', guestPrincipalId: 'guest_id-linked-cust' },
      { id: 'helper-with-wallet', uid: 'helper-with-wallet', identityId: 'id-helper-1' },
    ],
    whatsappConversations: [
      { id: 'id-guest-1', identityId: 'id-guest-1', whatsappOnboarding: { role: 'customer', homeAddress: '10 Mandela Rd' } },
      { id: 'id-prospective-helper', identityId: 'id-prospective-helper', whatsappOnboarding: { role: 'helper', stage: 'awaiting_helper_account_choice' } },
    ],
  });

  const ids = customers.map((item) => item.uid);
  assert.deepEqual(ids.sort(), ['cust-linked', 'cust-unlinked', 'guest_id-guest-1']);

  const linked = customers.find((item) => item.uid === 'cust-linked');
  assert.equal(linked.isGuest, false);
  assert.equal(linked.whatsappLinked, true);
  assert.equal(linked.whatsappPhoneNumber, '+27820001111');

  const unlinked = customers.find((item) => item.uid === 'cust-unlinked');
  assert.equal(unlinked.isGuest, false);
  assert.equal(unlinked.whatsappLinked, false);
  assert.equal(unlinked.whatsappPhoneNumber, '');

  const guest = customers.find((item) => item.uid === 'guest_id-guest-1');
  assert.equal(guest.isGuest, true);
  assert.equal(guest.whatsappLinked, false);
  assert.equal(guest.whatsappPhoneNumber, '+27829998888');
  assert.equal(guest.wallet.balance, -35);
  assert.equal(guest.customerProfile.serviceAddress, '10 Mandela Rd');
});

test('strict customer vs helper predicates separate roles cleanly', () => {
  assert.equal(isStrictCustomerProfile({ uid: 'u1', role: 'customer', wallet: { balance: 0 } }), true);
  assert.equal(isStrictCustomerProfile({ uid: 'h1', role: 'helper', wallet: { balance: 0 } }), false);
  assert.equal(isStrictCustomerProfile({ uid: 'a1', role: 'admin', wallet: { balance: 0 } }), false);
  assert.equal(isStrictCustomerProfile({ uid: 'g1', id: 'guest_123', role: 'customer' }), false);
  assert.equal(isStrictHelperProfile({ uid: 'h1', role: 'helper' }), true);
  assert.equal(isStrictHelperProfile({ uid: 'c1', role: 'customer' }), false);
});

test('attachWhatsAppAccountMeta marks helpers with linked WhatsApp number vs unlinked', () => {
  const waMaps = buildWhatsAppMaps({
    whatsappIdentities: [
      { id: 'wa-h1', waId: '27831112222', whatsappPhoneNumber: '+27831112222', linkedFirebaseUid: 'h1', verifiedAt: 123 },
    ],
    whatsappUserLinks: [
      { id: 'h1', uid: 'h1', identityId: 'wa-h1' },
    ],
  });

  const h1 = attachWhatsAppAccountMeta({ uid: 'h1', role: 'helper', phoneNumber: '+27831112222' }, waMaps);
  const h2 = attachWhatsAppAccountMeta({ uid: 'h2', role: 'helper', phoneNumber: '+27839990000' }, waMaps);

  assert.equal(h1.whatsappLinked, true);
  assert.equal(h1.whatsappPhoneNumber, '+27831112222');
  assert.equal(h2.whatsappLinked, false);
  assert.equal(h2.whatsappPhoneNumber, '');
});

test('matchCustomerRequests reconciles guest bookings onto both guests and linked customers', () => {
  const requests = [
    { id: 'r1', customerId: 'guest_id-linked-cust', originIdentityId: 'id-linked-cust' },
    { id: 'r2', customerId: 'cust-linked' },
    { id: 'r3', customerId: 'other-user' },
  ];

  const matched = matchCustomerRequests(
    { uid: 'cust-linked', identityId: 'id-linked-cust', whatsappGuestPrincipalIds: ['guest_id-linked-cust'] },
    requests,
  );
  assert.deepEqual(matched.map((item) => item.id), ['r1', 'r2']);
});

test('normalizeAdminProfile exposes helper isTester flag cleanly without leaking to customer classification', async () => {
  const { normalizeAdminProfile } = await import('./adminDirectory.js');
  const helper = normalizeAdminProfile({ uid: 'h-test', role: 'helper', isTester: true });
  const standard = normalizeAdminProfile({ uid: 'h-std', role: 'helper' });

  assert.equal(helper.isTester, true);
  assert.equal(standard.isTester, false);
  assert.equal(isStrictHelperProfile(helper), true);
  assert.equal(isStrictCustomerProfile(helper), false);
});

