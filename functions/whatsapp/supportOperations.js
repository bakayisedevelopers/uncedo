'use strict';

const { createHash } = require('node:crypto');
const { createOrAppendWhatsAppSupportMessage } = require('./supportTicketService');

const BUILTIN_PLATFORM_POLICIES = Object.freeze([
  {
    id: 'policy_pricing',
    title: 'How Uncedo pricing and travel fees work',
    category: 'pricing',
    keywords: ['price', 'pricing', 'cost', 'quote', 'fee', 'travel', 'callout', 'how much', 'multiplier', 'surge'],
    summary: 'Every Uncedo quote shows an itemized breakdown in ZAR before you confirm: base service labor, selected service option, travel/callout fee, and any peak/demand or scheduled multiplier.',
    policyNote: 'Quotes lock for 15 minutes (or until expiry). Travel fees depend on the service category rules shown in your quote.',
  },
  {
    id: 'policy_waiting',
    title: 'Arrival grace period and waiting fee',
    category: 'waiting',
    keywords: ['wait', 'waiting', 'grace', '10 minutes', 'late', 'delay', 'arrival', 'pin'],
    summary: 'Once a helper arrives and notifies you, the first 10 minutes are free. Waiting charges only apply after the 10-minute grace period if the job has not started due to customer delay.',
    policyNote: 'Always share your 6-digit arrival PIN with your helper only once they are physically at your location.',
  },
  {
    id: 'policy_payments',
    title: 'Card payments, cash rules, and unpaid balances',
    category: 'payments',
    keywords: ['pay', 'payment', 'card', 'paystack', 'cash', 'wallet', 'debt', 'unpaid', 'charged', 'debited', 'refund'],
    summary: 'Uncedo accepts Paystack card payments (including saved cards or checkout links) and cash only for categories/requests where cash is enabled. Unpaid completed jobs or unpaid cancellation fees block new bookings until settled.',
    policyNote: 'If your bank or card was debited while Uncedo still shows unpaid, ask the assistant to verify and reconcile your Paystack payment immediately.',
  },
  {
    id: 'policy_cancellations',
    title: 'Cancellations and cancellation fees',
    category: 'cancellations',
    keywords: ['cancel', 'cancellation', 'fee', 'refund', 'reschedule'],
    summary: 'Canceling before a helper is assigned is usually free. Canceling after a helper is assigned, en route, or has arrived may incur a cancellation fee covering helper travel and time.',
    policyNote: 'The assistant previews any applicable cancellation fee and asks for confirmation before charging.',
  },
  {
    id: 'policy_helper_onboarding',
    title: 'Helper onboarding, verification, and wallet commissions',
    category: 'helpers',
    keywords: ['helper', 'verify', 'verification', 'police', 'clearance', 'payout', 'agreement', 'online', 'gps', 'capitec', 'commission'],
    summary: 'Helpers need an approved profile photo, at least one approved service offering with work photos, signed Helper Agreement, verified payout bank details, approved police clearance (when enabled), and a linked WhatsApp number.',
    policyNote: 'Helpers with a negative wallet balance from cash commissions can settle via future non-cash jobs or EFT to Capitec 1569166828 (Reference: WhatsApp number).',
  },
  {
    id: 'policy_safety',
    title: 'Safety, conduct, and dispute protection',
    category: 'safety',
    keywords: ['rude', 'abuse', 'abusive', 'harass', 'threat', 'unsafe', 'safety', 'report', 'inappropriate', 'steal', 'theft', 'suspend'],
    summary: 'Uncedo enforces strict respect and safety standards for both customers and helpers. Urgent safety or conduct reports log an immediate safety case and temporarily freeze matching/bookings on the reported party while Admin Support reviews the case.',
    policyNote: 'If you are in immediate physical danger, please contact local emergency services (10111 / 112) first, then report the incident here so our safety team can freeze the account.',
  },
]);

function cleanText(value, max = 500) {
  return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function stableHashId(prefix, seed) {
  return `${prefix}_${createHash('sha256').update(String(seed || '')).digest('hex').slice(0, 24)}`;
}

function buildCaseReference(prefix, seed) {
  const digest = createHash('sha256').update(String(seed || Date.now())).digest('hex').slice(0, 6).toUpperCase();
  return `${prefix}-${digest}`;
}

function scoreMatch(text, tokens) {
  if (!tokens.length) return 1;
  const hay = String(text || '').toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (hay.includes(token)) score += 1;
  }
  return score;
}

async function executePlatformHelpAndFaqs({ db, query = '', topic = '' } = {}) {
  const cleanQuery = cleanText(query, 160);
  const cleanTopic = cleanText(topic, 80).toLowerCase();
  const tokens = `${cleanQuery} ${cleanTopic}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  let firestoreArticles = [];
  if (db) {
    const snap = await db.collection('supportArticles').limit(40).get().catch(() => null);
    firestoreArticles = (snap?.docs || [])
      .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
      .filter((item) => {
        const status = String(item.status || (item.published === false ? 'draft' : 'published')).toLowerCase();
        return item.active !== false && status !== 'draft' && status !== 'archived';
      })
      .map((item) => ({
        id: String(item.id),
        title: cleanText(item.title || item.question || 'Support Article', 120),
        category: cleanText(item.category || 'general', 40).toLowerCase(),
        summary: cleanText(item.summary || item.answer || item.content || item.body || '', 400),
        searchBlob: `${item.title || ''} ${item.question || ''} ${item.category || ''} ${item.summary || ''} ${item.answer || ''} ${item.content || ''} ${(Array.isArray(item.tags) ? item.tags.join(' ') : '')}`,
      }));
  }

  const scoredDb = firestoreArticles
    .map((item) => ({ item, score: scoreMatch(item.searchBlob, tokens) + (cleanTopic && item.category.includes(cleanTopic) ? 2 : 0) }))
    .filter((entry) => !tokens.length || entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ item }) => ({
      id: item.id,
      title: item.title,
      category: item.category || 'general',
      summary: item.summary,
    }));

  const scoredBuiltin = BUILTIN_PLATFORM_POLICIES
    .map((policy) => ({
      policy,
      score: scoreMatch(`${policy.title} ${policy.category} ${policy.keywords.join(' ')} ${policy.summary}`, tokens)
        + (cleanTopic && policy.category.includes(cleanTopic) ? 2 : 0),
    }))
    .filter((entry) => !tokens.length || entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const articles = [
    ...scoredDb,
    ...scoredBuiltin
      .filter(({ policy }) => !scoredDb.some((a) => a.title.toLowerCase() === policy.title.toLowerCase()))
      .map(({ policy }) => ({
        id: policy.id,
        title: policy.title,
        category: policy.category,
        summary: policy.summary,
      })),
  ].slice(0, 5);

  const policyNotes = scoredBuiltin
    .map(({ policy }) => policy.policyNote)
    .filter(Boolean)
    .slice(0, 4);

  return {
    code: 'found',
    topic: cleanTopic || cleanQuery || 'general',
    articles,
    policyNotes,
  };
}

async function executeReportSystemBug({
  db,
  admin,
  identityId,
  conversationRef,
  eventId,
  callerIdentity = {},
  requestId: rawRequestId = '',
  summary = '',
  screenOrFlow = '',
  expectedBehavior = '',
  stepsToReproduce = '',
  severity = 'medium',
  whatsappSupportEnabled = () => true,
  getRequestForIdentity,
} = {}) {
  if (!whatsappSupportEnabled()) {
    return { code: 'support-disabled', error: 'Support ticket logging on WhatsApp is currently unavailable.' };
  }
  const cleanSummary = cleanText(summary, 900);
  if (!cleanSummary) {
    return { code: 'missing-summary', error: 'Please describe what happened so I can log the bug report.' };
  }
  const normalizedSeverity = ['low', 'medium', 'high', 'critical'].includes(String(severity || '').toLowerCase())
    ? String(severity).toLowerCase()
    : 'medium';
  let requestId = cleanText(rawRequestId, 140);
  if (requestId && typeof getRequestForIdentity === 'function') {
    const access = await getRequestForIdentity({ db, identity: callerIdentity, requestId }).catch(() => ({ code: 'not-found' }));
    if (access.code !== 'found') requestId = '';
  }

  const caseReference = buildCaseReference('BUG', `${identityId}:${eventId}:${cleanSummary}`);
  const structuredText = [
    `[Bug Report ${caseReference}] (${normalizedSeverity.toUpperCase()})`,
    screenOrFlow ? `Area/Flow: ${cleanText(screenOrFlow, 120)}` : '',
    `What happened: ${cleanSummary}`,
    expectedBehavior ? `Expected: ${cleanText(expectedBehavior, 200)}` : '',
    stepsToReproduce ? `Steps: ${cleanText(stepsToReproduce, 400)}` : '',
  ].filter(Boolean).join('\n');

  const priority = normalizedSeverity === 'critical' ? 'urgent' : (normalizedSeverity === 'high' ? 'high' : 'normal');
  const ticket = await createOrAppendWhatsAppSupportMessage({
    db,
    admin,
    identityId,
    conversationRef,
    eventId,
    principalId: callerIdentity.linkedFirebaseUid || callerIdentity.guestPrincipalId || '',
    linkedUid: callerIdentity.linkedFirebaseUid || '',
    role: callerIdentity.role || (callerIdentity.guestPrincipalId ? 'customer' : 'unknown'),
    requestId,
    category: 'bug_report',
    priority,
    caseReference,
    keepAiActive: true,
    metadata: {
      severity: normalizedSeverity,
      screenOrFlow: cleanText(screenOrFlow, 120),
      expectedBehavior: cleanText(expectedBehavior, 200),
      stepsToReproduce: cleanText(stepsToReproduce, 500),
    },
    inbound: { text: structuredText, type: 'text' },
  });

  return {
    code: 'reported',
    ticketId: String(ticket?.ticketId || ''),
    caseReference,
    category: 'bug_report',
    severity: normalizedSeverity,
    requestId,
    aiRemainsActive: true,
  };
}

async function resolveCallerCustomerContext({ db, identity = {}, identityId = '' } = {}) {
  const linkedUid = String(identity.linkedFirebaseUid || '').trim();
  const guestPrincipalId = String(identity.guestPrincipalId || '').trim();
  const [linkedUserSnap, guestUserSnap, identitySnap] = await Promise.all([
    linkedUid ? db.collection('users').doc(linkedUid).get().catch(() => null) : Promise.resolve(null),
    guestPrincipalId ? db.collection('users').doc(guestPrincipalId).get().catch(() => null) : Promise.resolve(null),
    identityId ? db.collection('whatsappIdentities').doc(identityId).get().catch(() => null) : Promise.resolve(null),
  ]);
  const linkedUser = linkedUserSnap?.exists ? (linkedUserSnap.data() || {}) : {};
  const guestUser = guestUserSnap?.exists ? (guestUserSnap.data() || {}) : {};
  const identityDoc = identitySnap?.exists ? (identitySnap.data() || {}) : identity;
  const ownershipIds = [...new Set([
    linkedUid,
    guestPrincipalId,
    ...(Array.isArray(linkedUser.whatsappGuestPrincipalIds) ? linkedUser.whatsappGuestPrincipalIds : []),
  ].map((v) => String(v || '').trim()).filter(Boolean))];
  return { linkedUid, guestPrincipalId, linkedUser, guestUser, identityDoc, ownershipIds };
}

async function executeInspectBookingBlockerAndResumeDraft({
  db,
  admin,
  identityId,
  identity = {},
  conversationRef,
  action: rawAction = 'inspect',
  findUnpaidCompletedRequest,
  buildPaymentLink,
  catalog = [],
  getQuestionnaireForSelection,
  activeRequestStatuses = [],
} = {}) {
  const action = String(rawAction || 'inspect').trim().toLowerCase() === 'resume_draft' ? 'resume_draft' : 'inspect';
  const ctx = await resolveCallerCustomerContext({ db, identity, identityId });

  const draftSnap = identityId ? await db.collection('whatsappBookingDrafts').doc(identityId).get().catch(() => null) : null;
  const draft = draftSnap?.exists ? (draftSnap.data() || {}) : null;
  const draftService = draft?.serviceId ? catalog.find((item) => item.id === draft.serviceId) : null;
  let hasResumableDraft = Boolean(draft && draftService && String(draft.status || '').toLowerCase() !== 'confirmed');
  let draftServiceId = hasResumableDraft ? String(draftService.id) : '';
  let draftServiceName = hasResumableDraft ? String(draftService.label || draftService.id) : '';
  let missingQuestions = [];
  let missingPrompt = '';

  if (hasResumableDraft && typeof getQuestionnaireForSelection === 'function') {
    const questions = getQuestionnaireForSelection({
      services: [draftService],
      selectedPackageId: '',
      selectedOptionId: String(draft.selectedOptionId || ''),
    }) || [];
    const answers = draft.answers || {};
    missingQuestions = questions.filter((q) => q?.required !== false && (answers[q.id] === undefined || answers[q.id] === null || answers[q.id] === ''));
    missingPrompt = missingQuestions[0]?.prompt ? String(missingQuestions[0].prompt) : '';
  }

  const bookingFrozen = Boolean(
    ctx.linkedUser.bookingFrozen === true
    || ctx.linkedUser.suspended === true
    || ctx.linkedUser.blocked === true
    || ctx.guestUser.bookingFrozen === true
    || ctx.guestUser.suspended === true
    || ctx.identityDoc.bookingFrozen === true,
  );
  const freezeCaseId = String(
    ctx.linkedUser.freezeCaseId || ctx.guestUser.freezeCaseId || ctx.identityDoc.freezeCaseId || '',
  ).trim();

  if (bookingFrozen) {
    return {
      code: 'blocked',
      blockedBy: 'booking_frozen',
      explanation: `New bookings are temporarily frozen while our safety team reviews case ${freezeCaseId || 'on file'}.`,
      hasResumableDraft,
      draftServiceId,
      draftServiceName,
      missingPrompt,
      bookingFrozen: true,
      freezeCaseId,
      recommendedNextStep: 'Wait for Uncedo Support to complete the review or reply with details for the support team.',
    };
  }

  if (String(ctx.linkedUser.accountStatus || '').trim().toLowerCase() === 'pending_deletion') {
    return {
      code: 'blocked',
      blockedBy: 'account_pending_deletion',
      explanation: 'Your Uncedo account is scheduled for deletion and must be reactivated before placing a booking.',
      hasResumableDraft,
      draftServiceId,
      draftServiceName,
      missingPrompt,
      bookingFrozen: false,
      freezeCaseId: '',
      recommendedNextStep: 'Open the Uncedo app or website to reactivate your account, then resume booking.',
    };
  }

  const activeSnaps = await Promise.all(ctx.ownershipIds.map((id) => db.collection('serviceRequests')
    .where('customerId', '==', id)
    .where('status', 'in', activeRequestStatuses.length ? activeRequestStatuses : [
      'collecting_details', 'scheduled_pending', 'matching', 'helper_found',
      'busy_helper_confirmation', 'helper_queued', 'accepted',
      'driving', 'en_route', 'buying_resources', 'arrived', 'work_started', 'no_helper_available',
    ])
    .limit(3)
    .get()
    .catch(() => null)));
  const activeDocs = activeSnaps
    .flatMap((snap) => snap?.docs || [])
    .filter((docSnap) => String(docSnap.data()?.status || '').toLowerCase() !== 'collecting_details');
  if (activeDocs.length) {
    const activeDoc = activeDocs[0];
    const activeData = activeDoc.data() || {};
    const statusLower = String(activeData.status || '').toLowerCase();
    const canCancel = !['completed', 'canceled', 'cancelled'].includes(statusLower);
    return {
      code: 'blocked',
      blockedBy: 'active_request',
      explanation: `You already have an active Uncedo request (${activeData.publicRequestReference || activeDoc.id}) currently in "${statusLower.replace(/_/g, ' ')}" status.`,
      activeRequestId: activeDoc.id,
      activeRequestReference: String(activeData.publicRequestReference || activeDoc.id),
      activeRequestStatus: statusLower,
      activeRequestCanCancel: canCancel,
      hasResumableDraft,
      draftServiceId,
      draftServiceName,
      missingPrompt,
      bookingFrozen: false,
      freezeCaseId: '',
      recommendedNextStep: 'Complete or cancel your active request before starting a new booking.',
    };
  }

  const unpaid = typeof findUnpaidCompletedRequest === 'function'
    ? await findUnpaidCompletedRequest({
      db,
      principalId: ctx.linkedUid || ctx.guestPrincipalId,
      extraCustomerIds: ctx.ownershipIds,
    }).catch(() => null)
    : null;

  const walletBalance = Number(ctx.linkedUser?.wallet?.balance ?? ctx.guestUser?.wallet?.balance ?? 0);
  const hasNegativeWallet = Number.isFinite(walletBalance) && walletBalance < 0;

  if (unpaid || hasNegativeWallet) {
    const unpaidRequestId = String(unpaid?.unpaidRequestId || 'wallet_debt');
    const unpaidRequestReference = String(unpaid?.requestReference || unpaidRequestId);
    const unpaidAmount = Number(unpaid?.unpaidAmount ?? (hasNegativeWallet ? Math.abs(walletBalance) : 0));
    const paymentUrl = unpaid && unpaid.request && typeof buildPaymentLink === 'function'
      ? await buildPaymentLink({ requestId: unpaidRequestId, request: unpaid.request }).catch(() => '')
      : '';
    return {
      code: 'blocked',
      blockedBy: 'unpaid_request',
      explanation: `You have an unpaid balance of R${unpaidAmount.toFixed(2)} ZAR on ${unpaidRequestReference}. Paying it (or verifying a Paystack payment if already debited) will unlock bookings.`,
      unpaidRequestId,
      unpaidRequestReference,
      unpaidAmount,
      paymentUrl,
      hasResumableDraft,
      draftServiceId,
      draftServiceName,
      missingPrompt,
      bookingFrozen: false,
      freezeCaseId: '',
      recommendedNextStep: paymentUrl
        ? 'Complete the payment via the link, or if your card was already charged, ask me to verify your Paystack payment.'
        : 'Settle your outstanding balance or ask me to verify a Paystack payment.',
    };
  }

  if (action === 'resume_draft' && hasResumableDraft && conversationRef) {
    await conversationRef.set({
      currentMode: 'booking_intake',
      selectedServiceId: draftServiceId,
      selectedOptionId: String(draft.selectedOptionId || ''),
      selectedOptionTitle: String(draft.selectedOptionTitle || ''),
      collectedAnswers: draft.answers || {},
      missingQuestionIds: missingQuestions.map((q) => String(q.id)),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return {
      code: 'draft_resumed',
      blockedBy: 'none',
      explanation: `No account blockers found. Your ${draftServiceName} booking draft is ready to continue.`,
      hasResumableDraft: true,
      draftServiceId,
      draftServiceName,
      missingPrompt,
      bookingFrozen: false,
      freezeCaseId: '',
      recommendedNextStep: missingPrompt || 'Confirm your booking details or share your service address.',
    };
  }

  return {
    code: 'clear',
    blockedBy: 'none',
    explanation: hasResumableDraft
      ? `Your account is clear to book, and you have an unfinished ${draftServiceName} draft ready to resume.`
      : 'Your account has no active booking blockers and is ready for a new booking.',
    hasResumableDraft,
    draftServiceId,
    draftServiceName,
    missingPrompt,
    bookingFrozen: false,
    freezeCaseId: '',
    recommendedNextStep: hasResumableDraft
      ? (missingPrompt ? `Reply to resume your ${draftServiceName} draft (${missingPrompt})` : `Say "resume" to continue your ${draftServiceName} booking.`)
      : 'Tell me which service you would like to book.',
  };
}

function paystackTransactionBelongsToCaller({
  tx = {},
  requestId = '',
  callerEmails = [],
  expectedAmountMinor = 0,
  fromStoredAttempt = false,
} = {}) {
  const txAmount = Number(tx.amount || 0);
  const txCurrency = String(tx.currency || 'ZAR').toUpperCase();
  if (txCurrency !== 'ZAR') return false;
  if (expectedAmountMinor > 0 && txAmount !== expectedAmountMinor) return false;
  if (fromStoredAttempt) return true;

  const metaRequestId = String(tx.metadata?.uncedo_request_id || tx.metadata?.requestId || '').trim();
  if (metaRequestId && metaRequestId === requestId) return true;

  const txEmail = String(tx.customer?.email || '').trim().toLowerCase();
  if (!metaRequestId && txEmail && callerEmails.some((email) => email.toLowerCase() === txEmail)) {
    return true;
  }
  return false;
}

async function executeVerifyAndReconcileRequestPayment({
  db,
  admin,
  identityId,
  identity = {},
  conversationRef,
  eventId,
  requestId: rawRequestId = '',
  paystackReference: rawPaystackRef = '',
  note = '',
  paystackSecretKey = '',
  verifyPaystackTransaction,
  settleRequestPayment,
  issuePaidRequestPostEffects,
  buildPaymentLink,
  createUserNotificationOnce,
  whatsappSupportEnabled = () => true,
  sendHelperPaymentConfirmation,
  getRequestForIdentity,
  listRequests,
} = {}) {
  const cleanRef = cleanText(rawPaystackRef, 120);
  const cleanNote = cleanText(note, 500);
  const ctx = await resolveCallerCustomerContext({ db, identity, identityId });

  let targetRequest = null;
  if (rawRequestId && typeof getRequestForIdentity === 'function') {
    const access = await getRequestForIdentity({ db, identity, requestId: cleanText(rawRequestId, 140) });
    if (access.code === 'found') targetRequest = access.request;
    else if (access.code === 'forbidden') return { code: 'not-authorized', error: 'You do not have access to that service request.' };
  }

  if (!targetRequest && typeof listRequests === 'function') {
    const requests = await listRequests({ db, identity, perPrincipalLimit: 12, resultLimit: 12 }).catch(() => []);
    targetRequest = requests.find((r) => {
      const pStatus = String(r.paymentStatus || '').toLowerCase();
      const status = String(r.status || '').toLowerCase();
      return ['completed', 'canceled', 'cancelled'].includes(status) && pStatus !== 'paid' && pStatus !== 'not_applicable';
    }) || requests.find((r) => String(r.paymentStatus || '').toLowerCase() !== 'paid') || null;
  }

  if (!targetRequest) {
    return { code: 'no-unpaid-request', error: 'I could not find an unpaid service request on your account to verify.' };
  }

  const reqId = String(targetRequest.id);
  const publicRef = String(targetRequest.publicRequestReference || reqId);
  const serviceSummary = String(targetRequest.serviceSummary || targetRequest.subject || 'Service request');
  const expectedAmountRand = Number(
    targetRequest.cancellationFeeAmount
      ?? targetRequest.pricingSnapshot?.cancellationAmount
      ?? targetRequest.pricingSnapshot?.cashChargeAmount
      ?? targetRequest.totalAmount
      ?? targetRequest.pricingSnapshot?.finalAmount
      ?? targetRequest.pricingSnapshot?.totalAmount
      ?? 0,
  );
  const expectedAmountMinor = Math.max(0, Math.round(expectedAmountRand * 100));

  if (String(targetRequest.paymentStatus || '').toLowerCase() === 'paid') {
    return {
      code: 'already_paid',
      requestId: reqId,
      publicRequestReference: publicRef,
      serviceSummary,
      amount: expectedAmountRand,
      currency: 'ZAR',
      paystackStatus: 'success',
      paystackReference: String(targetRequest.paymentReference || ''),
      helperNotified: false,
      ticketId: '',
      caseReference: '',
      paymentUrl: '',
    };
  }

  const paymentOpRef = db.collection('servicePaymentOperations').doc(reqId);
  const attemptsSnap = await paymentOpRef.collection('attempts').orderBy('createdAtMs', 'desc').limit(8).get().catch(() => null);
  const attempts = (attemptsSnap?.docs || []).map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }));

  const candidates = [];
  const seenRefs = new Set();
  for (const att of attempts) {
    const attRef = String(att.paystackReference || att.gatewayReference || att.reference || '').trim();
    if (!attRef || seenRefs.has(attRef)) continue;
    seenRefs.add(attRef);
    candidates.push({
      reference: attRef,
      attemptId: String(att.attemptId || att.id),
      amountMinor: Number(att.amountMinor || expectedAmountMinor) || expectedAmountMinor,
      fromStoredAttempt: true,
    });
  }
  if (cleanRef && !seenRefs.has(cleanRef)) {
    seenRefs.add(cleanRef);
    candidates.unshift({
      reference: cleanRef,
      attemptId: `wa_reconcile_${stableHashId('att', `${reqId}:${cleanRef}`)}`,
      amountMinor: expectedAmountMinor,
      fromStoredAttempt: false,
    });
  }

  const callerEmails = [
    ctx.linkedUser.email,
    ctx.guestUser.email,
    targetRequest.customerEmail,
  ].map((e) => String(e || '').trim()).filter(Boolean);

  let verifiedSuccess = null;
  let lastPaystackStatus = candidates.length ? 'unverified' : 'no_reference';

  if (paystackSecretKey && typeof verifyPaystackTransaction === 'function') {
    for (const candidate of candidates) {
      if (!candidate.fromStoredAttempt) {
        const refClaimSnap = await db.collection('paystackReconciledReferences').doc(candidate.reference).get().catch(() => null);
        if (refClaimSnap?.exists && String(refClaimSnap.data()?.requestId || '') !== reqId) {
          lastPaystackStatus = 'reference_bound_to_other_request';
          continue;
        }
      }

      const verification = await verifyPaystackTransaction({
        paystackSecretKey,
        reference: candidate.reference,
        amountMinor: candidate.amountMinor,
        currency: 'ZAR',
      }).catch(() => ({ outcome: 'unknown' }));

      if (verification?.outcome === 'success') {
        const tx = verification.transaction || {};
        const belongs = paystackTransactionBelongsToCaller({
          tx,
          requestId: reqId,
          callerEmails,
          expectedAmountMinor: candidate.amountMinor,
          fromStoredAttempt: candidate.fromStoredAttempt,
        });
        if (!belongs) {
          lastPaystackStatus = 'ownership_mismatch';
          continue;
        }
        verifiedSuccess = {
          candidate,
          verification,
          transaction: tx,
        };
        break;
      }

      lastPaystackStatus = String(verification?.reason || verification?.outcome || 'not_paid');
    }
  } else {
    lastPaystackStatus = 'gateway_unavailable';
  }

  if (verifiedSuccess) {
    const { candidate, transaction: tx } = verifiedSuccess;
    const claimRef = db.collection('paystackReconciledReferences').doc(candidate.reference);
    const claimOk = await db.runTransaction(async (transaction) => {
      const existingClaim = await transaction.get(claimRef);
      if (existingClaim.exists && String(existingClaim.data()?.requestId || '') !== reqId) {
        return false;
      }
      if (!existingClaim.exists) {
        transaction.set(claimRef, {
          reference: candidate.reference,
          requestId: reqId,
          customerId: String(targetRequest.customerId || ''),
          transactionId: tx?.id ? String(tx.id) : '',
          reconciledAtMs: Date.now(),
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      return true;
    });

    if (!claimOk) {
      return { code: 'reference_conflict', error: 'That payment reference is already linked to another request.' };
    }

    // Ensure attempt doc exists if reconciling from a user-supplied reference
    if (!candidate.fromStoredAttempt) {
      await paymentOpRef.collection('attempts').doc(candidate.attemptId).set({
        attemptId: candidate.attemptId,
        requestId: reqId,
        customerId: String(targetRequest.customerId || ''),
        method: 'card_checkout',
        amountMinor: Number(tx.amount || expectedAmountMinor),
        amount: Math.round(Number(tx.amount || expectedAmountMinor)) / 100,
        currency: 'ZAR',
        paystackReference: candidate.reference,
        status: 'pending',
        source: 'whatsapp_ai_reconciliation',
        createdAtMs: Date.now(),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    const settleResult = await settleRequestPayment({
      db,
      admin,
      requestId: reqId,
      attemptId: candidate.attemptId,
      outcome: 'success',
      gatewayTransactionId: tx?.id ? String(tx.id) : '',
      gatewayReference: candidate.reference,
      providerStatus: String(tx?.status || 'success'),
      walletEnabled: true,
    });

    if (['settled', 'already-paid'].includes(settleResult?.action)) {
      if (typeof issuePaidRequestPostEffects === 'function') {
        await issuePaidRequestPostEffects({ requestId: reqId, paymentResult: settleResult }).catch(() => null);
      }

      const helperId = String(targetRequest.helperAssignment?.helperId || '').trim();
      let helperNotified = false;
      if (helperId) {
        if (typeof createUserNotificationOnce === 'function') {
          await createUserNotificationOnce({
            notificationId: `payment_reconciled_${reqId}_${candidate.attemptId}_helper`,
            userId: helperId,
            title: 'Customer payment confirmed',
            message: `Payment of R${expectedAmountRand.toFixed(2)} ZAR for ${serviceSummary} (${publicRef}) has been confirmed via Paystack.`,
            type: 'payment_confirmed',
            requestId: reqId,
            targetPath: `/provider/requests/${reqId}`,
            metadata: { requestId: reqId, paymentStatus: 'paid', reference: candidate.reference },
          }).catch(() => null);
          helperNotified = true;
        }
        if (typeof sendHelperPaymentConfirmation === 'function') {
          const waSent = await sendHelperPaymentConfirmation({
            helperId,
            requestId: reqId,
            publicRequestReference: publicRef,
            serviceSummary,
            amountRand: expectedAmountRand,
          }).catch(() => false);
          if (waSent) helperNotified = true;
        }
      }

      return {
        code: 'reconciled',
        requestId: reqId,
        publicRequestReference: publicRef,
        serviceSummary,
        amount: expectedAmountRand,
        currency: 'ZAR',
        paystackStatus: 'success',
        paystackReference: candidate.reference,
        helperNotified,
        ticketId: '',
        caseReference: '',
        paymentUrl: '',
      };
    }
  }

  const paymentUrl = typeof buildPaymentLink === 'function'
    ? await buildPaymentLink({ requestId: reqId, request: targetRequest }).catch(() => '')
    : '';

  const userClaimsDebit = Boolean(cleanRef || cleanNote);
  let ticketId = '';
  let caseReference = '';
  if (userClaimsDebit && whatsappSupportEnabled()) {
    caseReference = buildCaseReference('PAY', `${identityId}:${reqId}:${eventId}`);
    const ticket = await createOrAppendWhatsAppSupportMessage({
      db,
      admin,
      identityId,
      conversationRef,
      eventId,
      principalId: identity.linkedFirebaseUid || identity.guestPrincipalId || '',
      linkedUid: identity.linkedFirebaseUid || '',
      role: identity.role || (identity.guestPrincipalId ? 'customer' : 'unknown'),
      requestId: reqId,
      category: 'payment_discrepancy',
      priority: 'high',
      caseReference,
      keepAiActive: true,
      metadata: {
        paystackStatus: lastPaystackStatus,
        suppliedReference: cleanRef,
        expectedAmountRand,
      },
      inbound: {
        text: `[Payment Discrepancy ${caseReference}] Request ${publicRef} (${serviceSummary}) shows Paystack status "${lastPaystackStatus}".${cleanRef ? ` Supplied reference: ${cleanRef}.` : ''}${cleanNote ? ` Customer note: ${cleanNote}` : ''}`,
        type: 'text',
      },
    });
    ticketId = String(ticket?.ticketId || '');
  }

  return {
    code: ticketId ? 'not_confirmed_ticket_logged' : 'still_unpaid',
    requestId: reqId,
    publicRequestReference: publicRef,
    serviceSummary,
    amount: expectedAmountRand,
    currency: 'ZAR',
    paystackStatus: lastPaystackStatus,
    paystackReference: cleanRef,
    helperNotified: false,
    ticketId,
    caseReference,
    paymentUrl,
  };
}

async function executeReportSafetyOrConductIncident({
  db,
  admin,
  identityId,
  identity = {},
  conversationRef,
  eventId,
  requestId: rawRequestId = '',
  summary = '',
  incidentType = 'other_safety_violation',
  targetRole = 'auto',
  whatsappSupportEnabled = () => true,
  getRequestForIdentity,
  listRequests,
  sendParticipantNotice,
  createUserNotificationOnce,
  onHelperFreezeUpdated,
} = {}) {
  if (!whatsappSupportEnabled()) {
    return { code: 'support-disabled', error: 'Safety reporting on WhatsApp is currently unavailable.' };
  }
  const cleanSummary = cleanText(summary, 900);
  if (!cleanSummary) {
    return { code: 'missing-summary', error: 'Please describe the safety or conduct issue so we can log the case.' };
  }

  const callerRole = String(identity.role || (identity.guestPrincipalId ? 'customer' : 'customer')).trim().toLowerCase();
  const isHelperCaller = callerRole === 'helper';
  const reportedRole = targetRole === 'helper' || targetRole === 'customer'
    ? targetRole
    : (isHelperCaller ? 'customer' : 'helper');

  let targetRequest = null;
  if (rawRequestId && typeof getRequestForIdentity === 'function') {
    const access = await getRequestForIdentity({ db, identity, requestId: cleanText(rawRequestId, 140) }).catch(() => ({ code: 'not-found' }));
    if (access.code === 'found') targetRequest = access.request;
  }
  if (!targetRequest && typeof listRequests === 'function') {
    const requests = await listRequests({ db, identity, perPrincipalLimit: 10, resultLimit: 10 }).catch(() => []);
    targetRequest = requests.find((r) => (
      reportedRole === 'helper'
        ? Boolean(r.helperAssignment?.helperId)
        : Boolean(r.customerId)
    )) || null;
  }

  const reqId = targetRequest ? String(targetRequest.id) : '';
  const publicRef = targetRequest ? String(targetRequest.publicRequestReference || reqId) : '';
  const reportedUid = reportedRole === 'helper'
    ? String(targetRequest?.helperAssignment?.helperId || '').trim()
    : String(targetRequest?.customerId || '').trim();

  let reportedIdentityId = '';
  if (reportedUid) {
    if (reportedUid.startsWith('guest_') && reportedUid.startsWith('guest_wa_')) {
      reportedIdentityId = reportedUid.replace(/^guest_/, '');
    } else if (reportedUid.startsWith('guest_')) {
      const guestSnap = await db.collection('whatsappIdentities').where('guestPrincipalId', '==', reportedUid).limit(1).get().catch(() => null);
      reportedIdentityId = guestSnap?.docs?.[0]?.id || '';
    } else {
      const linkSnap = await db.collection('whatsappUserLinks').doc(reportedUid).get().catch(() => null);
      reportedIdentityId = String(linkSnap?.data()?.identityId || '').trim();
      if (!reportedIdentityId) {
        const fallbackSnap = await db.collection('whatsappIdentities').where('linkedFirebaseUid', '==', reportedUid).limit(1).get().catch(() => null);
        reportedIdentityId = fallbackSnap?.docs?.[0]?.id || '';
      }
    }
  }

  const canApplyFreeze = Boolean(reqId && reportedUid);
  const caseReference = buildCaseReference('CASE', `${identityId}:${reqId || 'no_req'}:${eventId}`);
  const nowMs = Date.now();
  const freezeReason = String(incidentType || 'other_safety_violation').toLowerCase();

  const ticket = await createOrAppendWhatsAppSupportMessage({
    db,
    admin,
    identityId,
    conversationRef,
    eventId,
    principalId: identity.linkedFirebaseUid || identity.guestPrincipalId || '',
    linkedUid: identity.linkedFirebaseUid || '',
    role: isHelperCaller ? 'helper' : 'customer',
    requestId: reqId,
    category: 'safety_incident',
    priority: 'urgent',
    caseReference,
    keepAiActive: false,
    metadata: {
      incidentType: freezeReason,
      reporterRole: isHelperCaller ? 'helper' : 'customer',
      reportedRole,
      reportedUid,
      reportedIdentityId,
      pendingAdminSuspension: canApplyFreeze,
      moderationOutcome: canApplyFreeze ? 'pending_review' : 'no_counterparty_matched',
      freezeApplied: canApplyFreeze,
    },
    inbound: {
      text: `[URGENT Safety Case ${caseReference}] (${freezeReason})\nReporter: ${isHelperCaller ? 'Helper' : 'Customer'}\nReported: ${reportedRole}${publicRef ? ` on ${publicRef}` : ''}\nDetails: ${cleanSummary}`,
      type: 'text',
    },
  });

  const ticketId = String(ticket?.ticketId || '');
  let freezeApplied = false;
  let reportedPartyNotified = false;

  if (canApplyFreeze) {
    if (reportedRole === 'helper') {
      await db.collection('users').doc(reportedUid).set({
        matchingFrozen: true,
        dispatchPaused: true,
        onlineStatus: 'offline',
        locationSharingEnabled: false,
        freezeCaseId: caseReference,
        freezeTicketId: ticketId,
        freezeReason,
        frozenAtMs: nowMs,
        frozenBy: 'ai_safety_triage',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      freezeApplied = true;
      if (typeof onHelperFreezeUpdated === 'function') {
        await onHelperFreezeUpdated(reportedUid).catch(() => null);
      }
    } else {
      const updates = [];
      if (!reportedUid.startsWith('guest_')) {
        updates.push(db.collection('users').doc(reportedUid).set({
          bookingFrozen: true,
          freezeCaseId: caseReference,
          freezeTicketId: ticketId,
          freezeReason,
          frozenAtMs: nowMs,
          frozenBy: 'ai_safety_triage',
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true }));
      }
      if (reportedIdentityId) {
        updates.push(db.collection('whatsappIdentities').doc(reportedIdentityId).set({
          bookingFrozen: true,
          freezeCaseId: caseReference,
          freezeTicketId: ticketId,
          freezeReason,
          frozenAtMs: nowMs,
          frozenBy: 'ai_safety_triage',
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true }));
      }
      await Promise.all(updates);
      freezeApplied = updates.length > 0;
    }

    await db.collection('auditEvents').doc(stableHashId('safety-freeze', `${ticketId}:${reportedUid}:${nowMs}`)).set({
      eventType: 'safety_incident_freeze_applied',
      ticketId,
      caseReference,
      requestId: reqId,
      reportedRole,
      reportedUid,
      reportedIdentityId,
      incidentType: freezeReason,
      actorType: 'whatsapp_ai_triage',
      createdAtMs: nowMs,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    }).catch(() => null);

    const noticeText = reportedRole === 'helper'
      ? `Safety & Conduct Notice (Ref: ${caseReference}): A report was logged on request ${publicRef}. Your Uncedo helper matching is temporarily paused pending Safety Team review. Reply here if you would like to submit your statement.`
      : `Safety & Conduct Notice (Ref: ${caseReference}): A report was logged on request ${publicRef}. New Uncedo bookings on your account are temporarily paused pending Safety Team review. Reply here if you would like to submit your statement.`;

    if (typeof createUserNotificationOnce === 'function' && !reportedUid.startsWith('guest_')) {
      await createUserNotificationOnce({
        notificationId: `safety_freeze_${ticketId}_${reportedUid}`,
        userId: reportedUid,
        title: `Safety review notice (${caseReference})`,
        message: noticeText,
        type: 'safety_case_notice',
        requestId: reqId,
        targetPath: reportedRole === 'helper' ? '/provider/support' : '/customer/support',
        metadata: { ticketId, caseReference, freezeApplied: true },
      }).catch(() => null);
    }

    if (typeof sendParticipantNotice === 'function' && reportedIdentityId) {
      reportedPartyNotified = Boolean(await sendParticipantNotice({
        identityId: reportedIdentityId,
        requestId: reqId,
        ticketId,
        caseReference,
        caseSubject: 'Account Safety Review',
        statusSummary: reportedRole === 'helper'
          ? 'Helper matching is temporarily paused pending Safety Team review'
          : 'New bookings are temporarily paused pending Safety Team review',
        noticeText,
      }).catch(() => false));
    }
  }

  return {
    code: 'incident_recorded',
    ticketId,
    caseReference,
    requestId: reqId,
    publicRequestReference: publicRef,
    reportedRole,
    freezeApplied,
    reportedPartyNotified,
    pendingAdminSuspension: freezeApplied,
  };
}

module.exports = {
  BUILTIN_PLATFORM_POLICIES,
  executeInspectBookingBlockerAndResumeDraft,
  executePlatformHelpAndFaqs,
  executeReportSafetyOrConductIncident,
  executeReportSystemBug,
  executeVerifyAndReconcileRequestPayment,
  paystackTransactionBelongsToCaller,
};
