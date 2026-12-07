'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HELPER_CASH_BLOCK_THRESHOLD_MINOR,
  buildDailyHelperDebtReminderIds,
  buildHelperNegativeWalletReminderContent,
  buildHelperWalletDebtSettlementLedgerId,
  canHelperReceiveRequestWithWallet,
  computeFullNegativeWalletSettlementMinor,
  formatSastDateKey,
  isHelperCashJobsPaused,
  pickFairnessCandidateWithDebtTieBreak,
  resolveHelperWalletSignedBalanceMinor,
  resolveRequestPaymentModeForDispatch,
  settleHelperWalletDebtPayment,
} = require('./helperNegativeWalletControl');

test('cash job pause threshold activates strictly at -R200.00 (-20000 minor) and lower', () => {
  assert.equal(HELPER_CASH_BLOCK_THRESHOLD_MINOR, -20000);
  assert.equal(isHelperCashJobsPaused(0), false);
  assert.equal(isHelperCashJobsPaused(-1), false);
  assert.equal(isHelperCashJobsPaused(-19999), false);
  assert.equal(isHelperCashJobsPaused(-20000), true);
  assert.equal(isHelperCashJobsPaused(-50000), true);
  assert.equal(isHelperCashJobsPaused(-60000), true);
});

test('cash vs card vs verification request gating respects -R200.00 rule', () => {
  const cashReq = { preSelectedPaymentType: 'cash' };
  const cardReq = { preSelectedPaymentType: 'card' };
  const verificationReq = { isVerificationJob: true, preSelectedPaymentType: 'verification_free' };
  const implicitServiceNoCardReq = { serviceIds: ['cash_only_service'] };

  assert.equal(canHelperReceiveRequestWithWallet({ balanceMinor: -19999, request: cashReq, cardPaymentAllowed: true }).allowed, true);
  assert.equal(canHelperReceiveRequestWithWallet({ balanceMinor: -20000, request: cashReq, cardPaymentAllowed: true }).allowed, false);
  assert.equal(canHelperReceiveRequestWithWallet({ balanceMinor: -55000, request: implicitServiceNoCardReq, cardPaymentAllowed: false }).allowed, false);

  assert.equal(canHelperReceiveRequestWithWallet({ balanceMinor: -55000, request: cardReq, cardPaymentAllowed: true }).allowed, true);
  assert.equal(canHelperReceiveRequestWithWallet({ balanceMinor: -55000, request: verificationReq, cardPaymentAllowed: false }).allowed, true);

  assert.equal(resolveRequestPaymentModeForDispatch(cardReq, { cardPaymentAllowed: true }).isCardPrioritized, true);
  assert.equal(resolveRequestPaymentModeForDispatch(cashReq, { cardPaymentAllowed: true }).isCardPrioritized, false);
  assert.equal(resolveRequestPaymentModeForDispatch(verificationReq, { cardPaymentAllowed: true }).isCardPrioritized, false);
});

test('card-job tie-breaker prioritizes <= -R200.00 helpers only within equally due tie set', () => {
  const compliant = { helper: { uid: 'h_clean', walletBalanceMinor: 5000 } };
  const minorDebt = { helper: { uid: 'h_minor_debt', walletBalanceMinor: -19999 } };
  const deepDebt = { helper: { uid: 'h_deep_debt', walletBalanceMinor: -20000 } };

  const pickedCard = pickFairnessCandidateWithDebtTieBreak({
    leastAssigned: [compliant, minorDebt, deepDebt],
    prioritizeNegativeWalletDebt: true,
    randomIndex: () => 0,
  });
  assert.equal(pickedCard.helper.uid, 'h_deep_debt');

  // Cash / verification requests do not trigger negative-wallet tie-break priority
  const pickedCash = pickFairnessCandidateWithDebtTieBreak({
    leastAssigned: [compliant, deepDebt],
    prioritizeNegativeWalletDebt: false,
    randomIndex: () => 0,
  });
  assert.equal(pickedCash.helper.uid, 'h_clean');
});

test('computes exact full negative balance settlement amount and resolves signed profile fallback', () => {
  assert.equal(resolveHelperWalletSignedBalanceMinor({ walletData: { balanceMinor: -25000 } }), -25000);
  assert.equal(resolveHelperWalletSignedBalanceMinor({ walletData: null, helperProfile: { wallet: { balance: -70 } } }), -7000);
  assert.equal(computeFullNegativeWalletSettlementMinor({ balanceMinor: -7000 }), 7000);
  assert.equal(computeFullNegativeWalletSettlementMinor({ balanceMinor: -20000 }), 20000);
  assert.equal(computeFullNegativeWalletSettlementMinor({ balanceMinor: 0 }), 0);
  assert.equal(computeFullNegativeWalletSettlementMinor({ balanceMinor: 1500 }), 0);
});

test('settleHelperWalletDebtPayment credits exact amount, writes ledger once, and is idempotent on retry', async () => {
  const store = new Map([
    ['helperWallets/helper_1', { helperId: 'helper_1', currency: 'ZAR', balanceMinor: -25000, balance: -250, schemaVersion: 2, createdAtMs: 1000 }],
    ['users/helper_1', { uid: 'helper_1', wallet: { balanceMinor: -25000, balance: -250, currency: 'ZAR' } }],
    ['paystackRequestPaymentReferences/ref_abc', { type: 'helper_wallet_settlement', helperId: 'helper_1', amountMinor: 25000, status: 'processing' }],
  ]);

  function docRef(path) {
    return {
      path,
      id: path.split('/').pop(),
      collection(sub) {
        return {
          doc(subId) {
            return docRef(`${path}/${sub}/${subId}`);
          },
        };
      },
    };
  }

  const fakeDb = {
    collection(name) {
      return {
        doc(id) {
          return docRef(`${name}/${id}`);
        },
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          const data = store.get(ref.path);
          return {
            exists: data !== undefined,
            id: ref.id,
            data: () => (data ? { ...data } : undefined),
          };
        },
        set(ref, data, opts = {}) {
          const prev = opts.merge ? (store.get(ref.path) || {}) : {};
          store.set(ref.path, { ...prev, ...data });
        },
        create(ref, data) {
          if (store.has(ref.path)) {
            throw new Error(`Document already exists: ${ref.path}`);
          }
          store.set(ref.path, { ...data });
        },
      };
      return fn(tx);
    },
  };

  const first = await settleHelperWalletDebtPayment({
    db: fakeDb,
    admin: null,
    helperId: 'helper_1',
    reference: 'ref_abc',
    amountMinor: 25000,
    method: 'saved_card',
    cardSummary: { brand: 'Visa', last4: '4242', cardId: 'card_1' },
    gatewayTransactionId: '998877',
    now: 2000,
  });

  assert.equal(first.action, 'settled');
  assert.equal(first.balanceBeforeMinor, -25000);
  assert.equal(first.balanceAfterMinor, 0);
  assert.equal(store.get('helperWallets/helper_1').balanceMinor, 0);
  assert.equal(store.get('users/helper_1').wallet.balanceMinor, 0);
  assert.equal(store.get('paystackRequestPaymentReferences/ref_abc').status, 'settled');

  const ledgerPath = `helperWallets/helper_1/transactions/${buildHelperWalletDebtSettlementLedgerId('ref_abc')}`;
  assert.equal(store.get(ledgerPath).entryType, 'helper_debt_card_settlement');
  assert.equal(store.get(ledgerPath).deltaMinor, 25000);

  const duplicate = await settleHelperWalletDebtPayment({
    db: fakeDb,
    admin: null,
    helperId: 'helper_1',
    reference: 'ref_abc',
    amountMinor: 25000,
    now: 3000,
  });

  assert.equal(duplicate.action, 'already-settled');
  assert.equal(store.get('helperWallets/helper_1').balanceMinor, 0);
});

test('daily reminder IDs use Africa/Johannesburg SAST date and copy reflects cash pause vs warning', () => {
  // 2026-05-01 22:30 UTC is 2026-05-02 00:30 SAST (UTC+2)
  const sastRolloverMs = Date.UTC(2026, 4, 1, 22, 30, 0);
  assert.equal(formatSastDateKey(sastRolloverMs), '2026-05-02');
  const ids = buildDailyHelperDebtReminderIds({ helperId: 'h_1', nowMs: sastRolloverMs });
  assert.equal(ids.notificationId, 'helper_debt_reminder_2026-05-02_h_1');
  assert.equal(ids.whatsappEventId, 'wa_helper_debt_reminder_2026-05-02_h_1');

  const warningCopy = buildHelperNegativeWalletReminderContent({
    firstName: 'Thabo',
    balanceMinor: -7000,
    helperWebBaseUrl: 'https://uncedo-helpers.bakayise.com/',
  });
  assert.equal(warningCopy.cashPaused, false);
  assert.equal(warningCopy.owedRands, '70.00');
  assert.equal(warningCopy.paymentsUrl, 'https://uncedo-helpers.bakayise.com/payments');
  assert.match(warningCopy.whatsappText, /https:\/\/uncedo-helpers\.bakayise\.com\/payments/);

  const pausedCopy = buildHelperNegativeWalletReminderContent({
    firstName: 'Thabo',
    balanceMinor: -25000,
    helperWebBaseUrl: 'https://uncedo-helpers.bakayise.com',
  });
  assert.equal(pausedCopy.cashPaused, true);
  assert.equal(pausedCopy.owedRands, '250.00');
  assert.match(pausedCopy.whatsappText, /cash job requests are currently paused/i);
  assert.match(pausedCopy.webMessage, /Cash job offers are paused/i);
  assert.match(pausedCopy.adminTemplateMessageText, /https:\/\/uncedo-helpers\.bakayise\.com\/payments/);
});

test('selectHelperNegativeWalletTemplate prefers approved uncedo_admin_message with clickable /payments link and falls back cleanly', () => {
  const { selectHelperNegativeWalletTemplate } = require('./helperNegativeWalletControl');

  const preferred = selectHelperNegativeWalletTemplate({
    approvedTemplateNames: ['uncedo_service_update', 'uncedo_admin_message', 'uncedo_support_reply'],
    firstName: 'Thabo',
    balanceMinor: -25000,
    helperWebBaseUrl: 'https://uncedo-helpers.bakayise.com',
    dateKey: '2026-12-05',
  });
  assert.equal(preferred.selected.templateName, 'uncedo_admin_message');
  assert.equal(preferred.selected.kind, 'admin_message');
  assert.equal(preferred.selected.components[0].parameters.length, 3);
  assert.match(preferred.selected.components[0].parameters[1].text, /-R250\.00/);
  assert.match(preferred.selected.components[0].parameters[1].text, /https:\/\/uncedo-helpers\.bakayise\.com\/payments/);
  assert.equal(preferred.selected.components[0].parameters[2].text, 'WALLET-2026-12-05');

  const fallbackSupport = selectHelperNegativeWalletTemplate({
    approvedTemplateNames: ['uncedo_service_update', 'uncedo_support_reply'],
    firstName: 'Thabo',
    balanceMinor: -7000,
    helperWebBaseUrl: 'https://uncedo-helpers.bakayise.com',
    dateKey: '2026-12-05',
  });
  assert.equal(fallbackSupport.selected.templateName, 'uncedo_support_reply');
  assert.match(fallbackSupport.selected.components[0].parameters[0].text, /https:\/\/uncedo-helpers\.bakayise\.com\/payments/);

  const noneApproved = selectHelperNegativeWalletTemplate({
    approvedTemplateNames: [],
    firstName: 'Thabo',
    balanceMinor: -7000,
  });
  assert.equal(noneApproved.selected, null);
});
