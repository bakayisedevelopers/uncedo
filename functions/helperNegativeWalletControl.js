'use strict';

const { createHash } = require('node:crypto');
const {
  helperProfileReference,
  helperWalletReference,
  normalizeWalletForClient,
  resolveSignedBalanceMinor,
  syncHelperWalletDocumentsInTransaction,
  toRandFromMinor,
  walletBalanceIsValid,
  walletFromSnapshot,
  walletLedgerReference,
  writeWalletLedger,
} = require('./helperWalletService');
const {
  buildAdminMessageTemplateComponents,
  buildServiceUpdateTemplateComponents,
  buildSupportReplyTemplateComponents,
} = require('./whatsapp/templatePayloads');

const HELPER_CASH_BLOCK_THRESHOLD_MINOR = -20000; // -R200.00 in minor cents
const HELPER_REMINDER_TIME_ZONE = 'Africa/Johannesburg';

function resolveHelperWalletSignedBalanceMinor({ walletData = null, helperProfile = null } = {}) {
  if (walletData && typeof walletData === 'object') {
    if (
      walletData.balanceMinor !== undefined
      || walletData.availableMinor !== undefined
      || walletData.outstandingCommissionMinor !== undefined
    ) {
      return resolveSignedBalanceMinor(walletData);
    }
    if (walletData.balance !== undefined && walletData.balance !== null && Number.isFinite(Number(walletData.balance))) {
      return Math.round(Number(walletData.balance) * 100);
    }
  }

  const profileWallet = helperProfile && typeof helperProfile === 'object' ? helperProfile.wallet : null;
  if (profileWallet && typeof profileWallet === 'object') {
    if (
      profileWallet.balanceMinor !== undefined
      || profileWallet.availableMinor !== undefined
      || profileWallet.outstandingCommissionMinor !== undefined
    ) {
      return resolveSignedBalanceMinor(profileWallet);
    }
    if (profileWallet.balance !== undefined && profileWallet.balance !== null && Number.isFinite(Number(profileWallet.balance))) {
      return Math.round(Number(profileWallet.balance) * 100);
    }
  }

  return 0;
}

function isHelperCashJobsPaused(balanceMinor = 0) {
  const numeric = Number(balanceMinor);
  if (!Number.isFinite(numeric)) return false;
  return numeric <= HELPER_CASH_BLOCK_THRESHOLD_MINOR;
}

function resolveRequestPaymentModeForDispatch(request = {}, { cardPaymentAllowed = true } = {}) {
  const preSelectedType = String(
    request?.preSelectedPaymentType
    || request?.requestPayload?.preSelectedPaymentType
    || '',
  ).trim().toLowerCase();
  const requestPaymentMethod = String(request?.paymentMethod || '').trim().toLowerCase();
  const isVerificationJob = request?.isVerificationJob === true || preSelectedType === 'verification_free';

  if (isVerificationJob) {
    return {
      isVerificationJob: true,
      isCashOnly: false,
      isCardPrioritized: false,
      preSelectedPaymentType: preSelectedType || 'verification_free',
    };
  }

  const explicitCash = preSelectedType === 'cash' || requestPaymentMethod === 'cash';
  const isCashOnly = explicitCash || cardPaymentAllowed === false;
  const isCardPrioritized = !isCashOnly && (preSelectedType === 'card' || cardPaymentAllowed !== false);

  return {
    isVerificationJob: false,
    isCashOnly,
    isCardPrioritized,
    preSelectedPaymentType: preSelectedType || null,
  };
}

function canHelperReceiveRequestWithWallet({
  balanceMinor = 0,
  request = {},
  cardPaymentAllowed = true,
} = {}) {
  const mode = resolveRequestPaymentModeForDispatch(request, { cardPaymentAllowed });
  if (!mode.isVerificationJob && mode.isCashOnly && isHelperCashJobsPaused(balanceMinor)) {
    return {
      allowed: false,
      reason: 'cash-jobs-paused-negative-wallet',
      ...mode,
    };
  }
  return {
    allowed: true,
    reason: null,
    ...mode,
  };
}

function resolveCandidateBalanceMinor(entry = {}) {
  const helper = entry?.helper && typeof entry.helper === 'object' ? entry.helper : entry;
  if (helper?.walletBalanceMinor !== undefined && helper?.walletBalanceMinor !== null) {
    const parsed = Number(helper.walletBalanceMinor);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return resolveHelperWalletSignedBalanceMinor({ helperProfile: helper });
}

function pickFairnessCandidateWithDebtTieBreak({
  leastAssigned = [],
  prioritizeNegativeWalletDebt = false,
  randomIndex = (length) => Math.floor(Math.random() * length),
} = {}) {
  const list = Array.isArray(leastAssigned) ? leastAssigned : [];
  if (!list.length) return null;

  if (prioritizeNegativeWalletDebt) {
    const debtTied = list.filter((entry) => isHelperCashJobsPaused(resolveCandidateBalanceMinor(entry)));
    if (debtTied.length > 0) {
      return debtTied[randomIndex(debtTied.length)];
    }
  }

  return list[randomIndex(list.length)];
}

function computeFullNegativeWalletSettlementMinor(walletData = null, helperProfile = null) {
  const signedMinor = resolveHelperWalletSignedBalanceMinor({ walletData, helperProfile });
  if (signedMinor >= 0) return 0;
  return Math.abs(signedMinor);
}

function buildHelperWalletDebtSettlementLedgerId(reference = '') {
  const digest = createHash('sha256').update(String(reference || '').trim()).digest('hex').slice(0, 40);
  return `debt_card_${digest}`;
}

async function settleHelperWalletDebtPayment({
  db,
  admin,
  helperId,
  reference,
  amountMinor,
  method = 'card_checkout',
  cardSummary = null,
  gatewayTransactionId = '',
  now = Date.now(),
}) {
  const safeHelperId = String(helperId || '').trim();
  const safeReference = String(reference || '').trim();
  const safeAmountMinor = Number(amountMinor);
  if (!safeHelperId || !safeReference || !Number.isSafeInteger(safeAmountMinor) || safeAmountMinor <= 0) {
    return { action: 'invalid' };
  }

  const refDoc = db.collection('paystackRequestPaymentReferences').doc(safeReference);
  const walletRef = helperWalletReference(db, safeHelperId);
  const userRef = helperProfileReference(db, safeHelperId);
  const ledgerRef = walletLedgerReference(walletRef, buildHelperWalletDebtSettlementLedgerId(safeReference));

  return db.runTransaction(async (transaction) => {
    const [rSnap, walletSnap, userSnap, ledgerSnap] = await Promise.all([
      transaction.get(refDoc),
      transaction.get(walletRef),
      transaction.get(userRef),
      transaction.get(ledgerRef),
    ]);

    const currentWallet = walletFromSnapshot(walletSnap, safeHelperId, now);
    if (ledgerSnap.exists || rSnap.data()?.status === 'settled') {
      return {
        action: 'already-settled',
        amountMinor: safeAmountMinor,
        amount: toRandFromMinor(safeAmountMinor),
        balanceBeforeMinor: resolveSignedBalanceMinor(currentWallet),
        balanceAfterMinor: resolveSignedBalanceMinor(currentWallet),
        wallet: normalizeWalletForClient(currentWallet),
      };
    }

    if (currentWallet.reconciliationBlocked || !walletBalanceIsValid(currentWallet)) {
      return {
        action: currentWallet.reconciliationBlocked ? 'reconciliation-blocked' : 'invalid-wallet-balance',
        wallet: normalizeWalletForClient(currentWallet),
      };
    }

    const balanceBeforeMinor = resolveSignedBalanceMinor(currentWallet);
    const balanceAfterMinor = balanceBeforeMinor + safeAmountMinor;
    const nextWallet = syncHelperWalletDocumentsInTransaction({
      transaction,
      walletRef,
      userRef,
      userSnap,
      helperId: safeHelperId,
      current: currentWallet,
      nextBalanceMinor: balanceAfterMinor,
      now,
    });

    const resolvedCardSummary = cardSummary && typeof cardSummary === 'object'
      ? {
          brand: String(cardSummary.brand || 'Card').slice(0, 40),
          last4: String(cardSummary.last4 || '').slice(-4),
          ...(cardSummary.cardId ? { cardId: String(cardSummary.cardId).slice(0, 80) } : {}),
        }
      : null;

    writeWalletLedger(transaction, ledgerRef, {
      operationId: `helper_debt_settlement:${safeReference}`,
      helperId: safeHelperId,
      entryType: 'helper_debt_card_settlement',
      settlementMethod: String(method || 'card_checkout'),
      amountMinor: safeAmountMinor,
      deltaMinor: safeAmountMinor,
      balanceBeforeMinor,
      balanceAfterMinor,
      gatewayReference: safeReference,
      ...(gatewayTransactionId ? { gatewayTransactionId: String(gatewayTransactionId) } : {}),
      ...(resolvedCardSummary ? { cardSummary: resolvedCardSummary } : {}),
      status: 'settled',
      description: `Settled negative helper wallet balance via Paystack card (R${toRandFromMinor(safeAmountMinor).toFixed(2)}).`,
      createdAtMs: now,
    });

    transaction.set(refDoc, {
      status: 'settled',
      settledAtMs: now,
      updatedAtMs: now,
      balanceBeforeMinor,
      balanceAfterMinor,
      ...(gatewayTransactionId ? { gatewayTransactionId: String(gatewayTransactionId) } : {}),
      ...(resolvedCardSummary ? { cardSummary: resolvedCardSummary } : {}),
    }, { merge: true });

    if (admin?.firestore?.FieldValue?.serverTimestamp) {
      transaction.set(refDoc, { updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    }

    return {
      action: 'settled',
      amountMinor: safeAmountMinor,
      amount: toRandFromMinor(safeAmountMinor),
      balanceBeforeMinor,
      balanceAfterMinor,
      wallet: normalizeWalletForClient(nextWallet),
    };
  });
}

function formatSastDateKey(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HELPER_REMINDER_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Number(nowMs || Date.now())));
  const lookup = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${lookup.year}-${lookup.month}-${lookup.day}`;
}

function buildDailyHelperDebtReminderIds({ helperId = '', nowMs = Date.now() } = {}) {
  const safeHelperId = String(helperId || '').trim();
  const dateKey = formatSastDateKey(nowMs);
  return {
    dateKey,
    notificationId: `helper_debt_reminder_${dateKey}_${safeHelperId}`,
    whatsappEventId: `wa_helper_debt_reminder_${dateKey}_${safeHelperId}`,
  };
}

function buildHelperNegativeWalletReminderContent({
  firstName = '',
  balanceMinor = 0,
  helperWebBaseUrl = 'https://uncedo-helpers.bakayise.com',
  dateKey = '',
} = {}) {
  const safeMinor = Number(balanceMinor || 0);
  const owedMinor = safeMinor < 0 ? Math.abs(safeMinor) : 0;
  const owedRands = (owedMinor / 100).toFixed(2);
  const cashPaused = isHelperCashJobsPaused(safeMinor);
  const greetingName = String(firstName || '').trim() || 'Partner';
  const cleanBaseUrl = String(helperWebBaseUrl || 'https://uncedo-helpers.bakayise.com').trim().replace(/\/+$/, '');
  const paymentsUrl = `${cleanBaseUrl}/payments`;
  const resolvedDateKey = String(dateKey || formatSastDateKey()).trim() || formatSastDateKey();

  const title = cashPaused
    ? `Cash jobs paused — settle -R${owedRands}`
    : `Your balance is negative (-R${owedRands})`;

  const webMessage = cashPaused
    ? `Your helper wallet balance is -R${owedRands}. Cash job offers are paused while your balance is -R200.00 or lower (card jobs remain active). Settle your balance securely by card on Payments.`
    : `Your helper wallet balance is -R${owedRands}. Settle your balance easily with a Paystack card on Payments so you do not hit the -R200.00 cash job pause.`;

  const whatsappText = cashPaused
    ? `Hi ${greetingName}, your Uncedo helper wallet balance is *-R${owedRands} ZAR*. Because it is at or below -R200.00, *cash job requests are currently paused* until you settle (you can still receive card jobs).\n\nSettle your full balance quickly with Paystack card on Helpers Web:\n${paymentsUrl}`
    : `Hi ${greetingName}, your Uncedo helper wallet balance is *-R${owedRands} ZAR*.\n\nSettle your negative balance easily by Paystack card so you do not miss out on cash jobs if it reaches -R200.00:\n${paymentsUrl}`;

  const adminTemplateContextLabel = cashPaused
    ? 'Cash Jobs Paused — Settle Balance'
    : 'Negative Wallet Balance Reminder';

  const adminTemplateMessageText = cashPaused
    ? `Hi ${greetingName}, your Uncedo helper wallet balance is -R${owedRands} ZAR. Cash job requests are currently paused until you settle (card jobs remain open). Click here to pay your balance by card: ${paymentsUrl}`
    : `Hi ${greetingName}, your Uncedo helper wallet balance is -R${owedRands} ZAR. Click here to pay your balance by card so you stay eligible for cash jobs: ${paymentsUrl}`;

  const adminTemplateReference = `WALLET-${resolvedDateKey}`;

  const templateStatusSummary = cashPaused
    ? `Negative wallet (-R${owedRands} ZAR) — cash jobs paused until settled. Pay by card: ${paymentsUrl}`
    : `Negative wallet (-R${owedRands} ZAR). Pay by card to avoid cash pause: ${paymentsUrl}`;

  return {
    dateKey: resolvedDateKey,
    owedMinor,
    owedRands,
    cashPaused,
    paymentsUrl,
    title,
    webMessage,
    whatsappText,
    adminTemplateContextLabel,
    adminTemplateMessageText,
    adminTemplateReference,
    templateStatusSummary,
  };
}

function buildComponentsForTemplate({ templateName, env = process.env, content }) {
  const cleanName = String(templateName || '').trim();
  const adminName = String(env.WHATSAPP_ADMIN_MESSAGE_TEMPLATE_NAME || 'uncedo_admin_message').trim();
  const supportName = String(env.WHATSAPP_SUPPORT_REPLY_TEMPLATE_NAME || 'uncedo_support_reply').trim();
  const serviceName = String(env.WHATSAPP_SERVICE_UPDATE_TEMPLATE_NAME || 'uncedo_service_update').trim();

  if (cleanName === adminName || cleanName === 'uncedo_admin_message') {
    return {
      kind: 'admin_message',
      components: buildAdminMessageTemplateComponents({
        mediaType: 'text',
        contextLabel: content.adminTemplateContextLabel,
        messageText: content.adminTemplateMessageText,
        referenceCode: content.adminTemplateReference,
      }),
      renderedPreview: `Message from Uncedo Operations (${content.adminTemplateContextLabel}):\n\n${content.adminTemplateMessageText}\n\nReference: ${content.adminTemplateReference}. Reply directly to this message to respond to our team.`,
    };
  }
  if (cleanName === supportName || cleanName === 'uncedo_support_reply') {
    return {
      kind: 'support_reply',
      components: buildSupportReplyTemplateComponents(content.adminTemplateMessageText),
      renderedPreview: `Uncedo support update: ${content.adminTemplateMessageText}. Please reply to this message if you need further help.`,
    };
  }
  if (cleanName === serviceName || cleanName === 'uncedo_service_update') {
    return {
      kind: 'service_update',
      components: buildServiceUpdateTemplateComponents({
        service: 'Helper Wallet Balance',
        update: content.templateStatusSummary,
      }),
      renderedPreview: `Update for Helper Wallet Balance: ${content.templateStatusSummary}. Reply to this message if you need help.`,
    };
  }
  return null;
}

function resolveNegativeWalletTemplateCandidates(env = process.env) {
  const overrideName = String(env.WHATSAPP_HELPER_WALLET_REMINDER_TEMPLATE_NAME || '').trim();
  const overrideLang = String(env.WHATSAPP_HELPER_WALLET_REMINDER_TEMPLATE_LANGUAGE || '').trim();
  const adminName = String(env.WHATSAPP_ADMIN_MESSAGE_TEMPLATE_NAME || 'uncedo_admin_message').trim();
  const adminLang = String(env.WHATSAPP_ADMIN_MESSAGE_TEMPLATE_LANGUAGE || env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim();
  const supportName = String(env.WHATSAPP_SUPPORT_REPLY_TEMPLATE_NAME || 'uncedo_support_reply').trim();
  const supportLang = String(env.WHATSAPP_SUPPORT_REPLY_TEMPLATE_LANGUAGE || env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim();
  const serviceName = String(env.WHATSAPP_SERVICE_UPDATE_TEMPLATE_NAME || 'uncedo_service_update').trim();
  const serviceLang = String(env.WHATSAPP_SERVICE_UPDATE_TEMPLATE_LANGUAGE || env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim();

  const rawList = [
    ...(overrideName ? [{
      templateName: overrideName,
      languageCode: overrideLang || adminLang || 'en_US',
      role: 'explicit_override',
      rationale: 'Configured explicitly via WHATSAPP_HELPER_WALLET_REMINDER_TEMPLATE_NAME.',
    }] : []),
    {
      templateName: adminName,
      languageCode: adminLang || 'en_US',
      role: 'preferred_general_message',
      rationale: 'Best fit: approved general Uncedo Operations message template with 900-char body capacity to show balance owed, cash status, and the direct /payments link inside the message text.',
    },
    {
      templateName: supportName,
      languageCode: supportLang || 'en_US',
      role: 'fallback_support_reply',
      rationale: 'Fallback general support update template carrying balance owed and payment link.',
    },
    {
      templateName: serviceName,
      languageCode: serviceLang || 'en_US',
      role: 'fallback_service_update',
      rationale: 'Compact fallback service update template (240-char limit on status summary).',
    },
  ];

  const seen = new Set();
  return rawList.filter((item) => {
    if (!item.templateName || seen.has(item.templateName)) return false;
    seen.add(item.templateName);
    return true;
  });
}

function selectHelperNegativeWalletTemplate({
  approvedTemplateNames = [],
  env = process.env,
  content = null,
  firstName = 'Partner',
  balanceMinor = -25000,
  helperWebBaseUrl = 'https://uncedo-helpers.bakayise.com',
  dateKey = '',
} = {}) {
  const approvedSet = new Set(
    (Array.isArray(approvedTemplateNames) ? approvedTemplateNames : [])
      .map((name) => String(name || '').trim())
      .filter(Boolean),
  );
  const resolvedContent = content || buildHelperNegativeWalletReminderContent({
    firstName,
    balanceMinor,
    helperWebBaseUrl,
    dateKey,
  });
  const candidates = resolveNegativeWalletTemplateCandidates(env);

  for (const candidate of candidates) {
    if (!approvedSet.has(candidate.templateName)) continue;
    const built = buildComponentsForTemplate({
      templateName: candidate.templateName,
      env,
      content: resolvedContent,
    });
    if (!built) continue;
    return {
      selected: {
        templateName: candidate.templateName,
        languageCode: candidate.languageCode,
        kind: built.kind,
        role: candidate.role,
        rationale: candidate.rationale,
        components: built.components,
        renderedPreview: built.renderedPreview,
      },
      candidates,
      content: resolvedContent,
    };
  }

  return {
    selected: null,
    candidates,
    content: resolvedContent,
  };
}

module.exports = {
  HELPER_CASH_BLOCK_THRESHOLD_MINOR,
  HELPER_REMINDER_TIME_ZONE,
  buildDailyHelperDebtReminderIds,
  buildHelperNegativeWalletReminderContent,
  buildHelperWalletDebtSettlementLedgerId,
  canHelperReceiveRequestWithWallet,
  computeFullNegativeWalletSettlementMinor,
  formatSastDateKey,
  isHelperCashJobsPaused,
  pickFairnessCandidateWithDebtTieBreak,
  resolveHelperWalletSignedBalanceMinor,
  resolveNegativeWalletTemplateCandidates,
  resolveRequestPaymentModeForDispatch,
  selectHelperNegativeWalletTemplate,
  settleHelperWalletDebtPayment,
};
