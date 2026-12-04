import { getFirebaseClients } from '../firebase/config';
import { reconcileOpenServiceRequests } from './requestReconciliationService';
import {
  attachWhatsAppAccountMeta,
  buildCustomerDirectory,
  buildGuestCustomerProfile,
  buildWhatsAppMaps,
  canonicalRole,
  isStrictCustomerProfile,
  isStrictHelperProfile,
  normalizeAdminProfile,
  normalizeRole,
  profileMatchesGroup,
} from '../utils/adminDirectory';
import {
  buildWhatsAppThreadSummaries,
  mergeWhatsAppTranscript,
} from '../utils/whatsappTranscript';

export { normalizeAdminProfile };

async function loadWhatsAppContext(db, firestoreModule) {
  const { collection, getDocs } = firestoreModule;
  const [identitiesRes, linksRes, conversationsRes] = await Promise.allSettled([
    getDocs(collection(db, 'whatsappIdentities')),
    getDocs(collection(db, 'whatsappUserLinks')),
    getDocs(collection(db, 'whatsappConversations')),
  ]);

  const toDocs = (result) => (
    result.status === 'fulfilled'
      ? result.value.docs.map((item) => ({ id: item.id, ...item.data() }))
      : []
  );

  const whatsappIdentities = toDocs(identitiesRes);
  const whatsappUserLinks = toDocs(linksRes);
  const whatsappConversations = toDocs(conversationsRes);

  return {
    whatsappIdentities,
    whatsappUserLinks,
    whatsappConversations,
    waMaps: buildWhatsAppMaps({
      whatsappIdentities,
      whatsappUserLinks,
      whatsappConversations,
    }),
  };
}

async function saveUserProfile(uid, nextProfile, traceLabel = 'admin:saveUserProfile') {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { db, firestoreModule } = clients;
  const { doc, getDoc, setDoc, serverTimestamp } = firestoreModule;
  const ref = doc(db, 'users', uid);
  const existing = await getDoc(ref);
  const current = existing.exists() ? existing.data() : {};

  console.info('[admin:user-write]', {
    traceLabel,
    uid,
    keys: Object.keys(nextProfile || {}),
  });

  await setDoc(
    ref,
    {
      ...current,
      ...nextProfile,
      updatedAt: serverTimestamp(),
      createdAt: current.createdAt || serverTimestamp(),
    },
    { merge: true },
  );

  const saved = await getDoc(ref);
  return saved.exists() ? normalizeAdminProfile({ uid: saved.id, ...saved.data() }) : null;
}

export async function getUserProfile(uid) {
  const clients = await getFirebaseClients();
  if (!clients || !uid) {
    return null;
  }

  const { db, firestoreModule } = clients;
  const { doc, getDoc } = firestoreModule;
  const snapshot = await getDoc(doc(db, 'users', uid));
  return snapshot.exists() ? normalizeAdminProfile({ uid: snapshot.id, ...snapshot.data() }) : null;
}

export async function listUsersByRole(activeRole) {
  const clients = await getFirebaseClients();
  if (!clients) {
    return [];
  }

  const { db, firestoreModule } = clients;
  const { collection, getDocs } = firestoreModule;
  const [snapshot, waContext] = await Promise.all([
    getDocs(collection(db, 'users')),
    loadWhatsAppContext(db, firestoreModule),
  ]);
  const normalizedGroup = normalizeRole(activeRole);
  const resolvedGroup = normalizedGroup === 'provider' ? 'helper' : normalizedGroup;

  if (resolvedGroup === 'customer') {
    const userDocs = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    return buildCustomerDirectory({
      userDocs,
      whatsappIdentities: waContext.whatsappIdentities,
      whatsappUserLinks: waContext.whatsappUserLinks,
      whatsappConversations: waContext.whatsappConversations,
    });
  }

  return snapshot.docs
    .filter((item) => !String(item.id || '').startsWith('guest_'))
    .map((item) => normalizeAdminProfile({ uid: item.id, ...item.data() }))
    .filter((profile) => {
      if (resolvedGroup === 'helper') return isStrictHelperProfile(profile);
      if (resolvedGroup === 'admin') return profileMatchesGroup(profile, 'admin');
      return [
        profile.role,
        profile.activeRole,
        ...(Array.isArray(profile.roles) ? profile.roles : []),
      ].map(canonicalRole).includes(canonicalRole(normalizedGroup));
    })
    .map((profile) => attachWhatsAppAccountMeta(profile, waContext.waMaps));
}

export async function listHelperProfiles() {
  const helpers = await listUsersByRole('helper');
  const serviceRows = await loadHelperServiceRows(helpers);
  return helpers.map((helper) => ({
    ...helper,
    helperServiceRows: serviceRows.filter((row) => row.helperUid === helper.uid),
  }));
}

export async function listCustomerProfiles() {
  return listUsersByRole('customer');
}

export async function getCustomerProfileDetails(customerId) {
  const safeId = String(customerId || '').trim();
  if (!safeId) return null;

  const clients = await getFirebaseClients();
  if (!clients) return null;

  const { db, firestoreModule } = clients;
  const { collection, doc, getDoc, getDocs, query, where } = firestoreModule;

  if (safeId.startsWith('guest_')) {
    const identityId = safeId.replace(/^guest_/, '');
    const [guestDocSnap, identitySnap, convSnap] = await Promise.all([
      getDoc(doc(db, 'users', safeId)).catch(() => null),
      identityId ? getDoc(doc(db, 'whatsappIdentities', identityId)).catch(() => null) : Promise.resolve(null),
      identityId ? getDoc(doc(db, 'whatsappConversations', identityId)).catch(() => null) : Promise.resolve(null),
    ]);

    let identity = identitySnap?.exists() ? { id: identitySnap.id, ...identitySnap.data() } : null;
    if (!identity) {
      const byGuestSnap = await getDocs(
        query(collection(db, 'whatsappIdentities'), where('guestPrincipalId', '==', safeId)),
      ).catch(() => null);
      const found = byGuestSnap?.docs?.[0];
      if (found) identity = { id: found.id, ...found.data() };
    }

    const guestUserDoc = guestDocSnap?.exists() ? { id: guestDocSnap.id, uid: guestDocSnap.id, ...guestDocSnap.data() } : null;
    if (!identity && !guestUserDoc) return null;

    const resolvedConv = convSnap?.exists()
      ? { id: convSnap.id, ...convSnap.data() }
      : (identity?.id
          ? await getDoc(doc(db, 'whatsappConversations', identity.id)).then((s) => (s.exists() ? { id: s.id, ...s.data() } : null)).catch(() => null)
          : null);

    return buildGuestCustomerProfile({
      identity: identity || { id: identityId, guestPrincipalId: safeId },
      conversation: resolvedConv,
      guestUserDoc,
    });
  }

  const [userSnap, userLinkSnap, linkedIdentitiesSnap] = await Promise.all([
    getDoc(doc(db, 'users', safeId)),
    getDoc(doc(db, 'whatsappUserLinks', safeId)).catch(() => null),
    getDocs(query(collection(db, 'whatsappIdentities'), where('linkedFirebaseUid', '==', safeId))).catch(() => null),
  ]);

  if (!userSnap.exists()) return null;
  const profile = normalizeAdminProfile({ uid: userSnap.id, ...userSnap.data() });
  if (!isStrictCustomerProfile(profile)) return null;

  const userLinks = userLinkSnap?.exists() ? [{ id: userLinkSnap.id, ...userLinkSnap.data() }] : [];
  const identities = linkedIdentitiesSnap ? linkedIdentitiesSnap.docs.map((item) => ({ id: item.id, ...item.data() })) : [];

  const linkedIdentityId = String(userLinks[0]?.identityId || identities[0]?.id || '').trim();
  const [linkIdentitySnap, convSnap] = await Promise.all([
    linkedIdentityId && !identities.some((item) => item.id === linkedIdentityId)
      ? getDoc(doc(db, 'whatsappIdentities', linkedIdentityId)).catch(() => null)
      : Promise.resolve(null),
    linkedIdentityId ? getDoc(doc(db, 'whatsappConversations', linkedIdentityId)).catch(() => null) : Promise.resolve(null),
  ]);

  if (linkIdentitySnap?.exists()) {
    identities.push({ id: linkIdentitySnap.id, ...linkIdentitySnap.data() });
  }
  const conversations = convSnap?.exists() ? [{ id: convSnap.id, ...convSnap.data() }] : [];

  return attachWhatsAppAccountMeta(profile, buildWhatsAppMaps({
    whatsappIdentities: identities,
    whatsappUserLinks: userLinks,
    whatsappConversations: conversations,
  }));
}

export async function getHelperProfileDetails(helperId) {
  const safeId = String(helperId || '').trim();
  if (!safeId) return null;

  const clients = await getFirebaseClients();
  if (!clients) return null;

  const { db, firestoreModule } = clients;
  const { collection, doc, getDoc, getDocs, query, where } = firestoreModule;

  const [userSnap, userLinkSnap, linkedIdentitiesSnap] = await Promise.all([
    getDoc(doc(db, 'users', safeId)),
    getDoc(doc(db, 'whatsappUserLinks', safeId)).catch(() => null),
    getDocs(query(collection(db, 'whatsappIdentities'), where('linkedFirebaseUid', '==', safeId))).catch(() => null),
  ]);

  if (!userSnap.exists()) return null;
  const profile = normalizeAdminProfile({ uid: userSnap.id, ...userSnap.data() });
  if (!isStrictHelperProfile(profile)) return null;

  const userLinks = userLinkSnap?.exists() ? [{ id: userLinkSnap.id, ...userLinkSnap.data() }] : [];
  const identities = linkedIdentitiesSnap ? linkedIdentitiesSnap.docs.map((item) => ({ id: item.id, ...item.data() })) : [];

  const linkedIdentityId = String(userLinks[0]?.identityId || identities[0]?.id || '').trim();
  const [linkIdentitySnap, convSnap] = await Promise.all([
    linkedIdentityId && !identities.some((item) => item.id === linkedIdentityId)
      ? getDoc(doc(db, 'whatsappIdentities', linkedIdentityId)).catch(() => null)
      : Promise.resolve(null),
    linkedIdentityId ? getDoc(doc(db, 'whatsappConversations', linkedIdentityId)).catch(() => null) : Promise.resolve(null),
  ]);

  if (linkIdentitySnap?.exists()) {
    identities.push({ id: linkIdentitySnap.id, ...linkIdentitySnap.data() });
  }
  const conversations = convSnap?.exists() ? [{ id: convSnap.id, ...convSnap.data() }] : [];

  return attachWhatsAppAccountMeta(profile, buildWhatsAppMaps({
    whatsappIdentities: identities,
    whatsappUserLinks: userLinks,
    whatsappConversations: conversations,
  }));
}

export async function updateCustomerModeration(uid, updates = {}) {
  const safeUid = String(uid || '').trim();
  if (!safeUid || safeUid.startsWith('guest_')) {
    throw new Error('Only registered customer accounts support account status changes.');
  }
  const profile = await getUserProfile(safeUid);
  if (!profile) {
    throw new Error('Customer profile not found.');
  }

  return saveUserProfile(safeUid, {
    ...profile,
    ...updates,
  }, 'admin:updateCustomerModeration');
}

export async function updateCustomerVerifyingStatus({
  uid = '',
  identityId = '',
  isGuest = false,
  verifyingCustomer = false,
} = {}) {
  const safeUid = String(uid || '').trim();
  const safeIdentityId = String(identityId || (safeUid.startsWith('guest_') ? safeUid.replace(/^guest_/, '') : '')).trim();
  if (!safeUid && !safeIdentityId) {
    throw new Error('Customer ID or WhatsApp identity ID is required.');
  }

  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { db, firestoreModule } = clients;
  const { collection, doc, getDocs, query, serverTimestamp, setDoc, where } = firestoreModule;
  const nextFlag = Boolean(verifyingCustomer);
  const writes = [];

  if (safeUid && !safeUid.startsWith('guest_') && !isGuest) {
    writes.push(
      setDoc(
        doc(db, 'users', safeUid),
        { verifyingCustomer: nextFlag, updatedAt: serverTimestamp() },
        { merge: true },
      ),
    );
    const linkedIds = new Set(safeIdentityId ? [safeIdentityId] : []);
    const linkedSnap = await getDocs(
      query(collection(db, 'whatsappIdentities'), where('linkedFirebaseUid', '==', safeUid)),
    ).catch(() => null);
    linkedSnap?.docs?.forEach((item) => {
      if (item.id) linkedIds.add(item.id);
    });
    linkedIds.forEach((id) => {
      writes.push(
        setDoc(
          doc(db, 'whatsappIdentities', id),
          { verifyingCustomer: nextFlag, updatedAt: serverTimestamp() },
          { merge: true },
        ),
      );
    });
  } else {
    const guestDocId = safeUid.startsWith('guest_')
      ? safeUid
      : (safeIdentityId ? `guest_${safeIdentityId}` : safeUid);
    if (safeIdentityId) {
      writes.push(
        setDoc(
          doc(db, 'whatsappIdentities', safeIdentityId),
          { verifyingCustomer: nextFlag, updatedAt: serverTimestamp() },
          { merge: true },
        ),
      );
    }
    if (guestDocId) {
      writes.push(
        setDoc(
          doc(db, 'users', guestDocId),
          {
            verifyingCustomer: nextFlag,
            ...(safeIdentityId ? { identityId: safeIdentityId } : {}),
            isGuest: true,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        ),
      );
    }
  }

  await Promise.all(writes);
  return getCustomerProfileDetails(safeUid || (safeIdentityId ? `guest_${safeIdentityId}` : ''));
}

export async function updateHelperModeration(uid, updates = {}) {
  const safeUid = String(uid || '').trim();
  if (!safeUid) {
    throw new Error('Helper UID is required.');
  }
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { db, firestoreModule } = clients;
  const { doc, getDoc, setDoc, serverTimestamp } = firestoreModule;
  const ref = doc(db, 'users', safeUid);
  const existing = await getDoc(ref);
  if (!existing.exists()) {
    throw new Error('Helper profile not found.');
  }

  console.info('[admin:user-write]', {
    traceLabel: 'admin:updateHelperModeration',
    uid: safeUid,
    keys: Object.keys(updates || {}),
  });

  await setDoc(
    ref,
    {
      ...updates,
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  );

  const saved = await getDoc(ref);
  return saved.exists() ? normalizeAdminProfile({ uid: saved.id, ...saved.data() }) : null;
}

export async function getHelperPoliceClearanceReview(helperUid) {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const call = clients.httpsCallable(clients.functions, 'getHelperPoliceClearanceReview');
  const result = await call({ helperUid: String(helperUid || '').trim() });
  return result.data || { helperUid, status: 'missing', submission: null };
}

export async function getHelperPoliceClearanceViewUrl(helperUid, submissionId = '') {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const call = clients.httpsCallable(clients.functions, 'getHelperPoliceClearanceViewUrl');
  const result = await call({ helperUid: String(helperUid || '').trim(), submissionId: String(submissionId || '').trim() });
  return result.data || null;
}

export async function reviewHelperPoliceClearance(helperUid, decision, reason = '') {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const call = clients.httpsCallable(clients.functions, 'reviewHelperPoliceClearance');
  const result = await call({ helperUid: String(helperUid || '').trim(), decision, reason });
  return result.data || null;
}

function normalizeHelperServiceOfferingRow(docId = '', data = {}, helperProfilesById = new Map()) {
  const helperId = String(data.helperId || '').trim();
  const helper = helperProfilesById.get(helperId) || {};
  const serviceId = String(data.serviceId || '').trim();
  return {
    providerUid: helperId,
    providerName: helper.fullName || helper.displayName || helper.email || 'Helper',
    helperUid: helperId,
    helperName: helper.fullName || helper.displayName || helper.email || 'Helper',
    providerEmail: helper.email || '',
    providerType: helper.providerType || 'individual',
    businessName: helper.businessName || '',
    city: helper.city || '',
    phoneNumber: helper.phoneNumber || '',
    suspended: Boolean(helper.suspended),
    verificationStatus: String(helper.verificationStatus || 'pending').toLowerCase(),
    serviceId,
    categoryId: String(data.categoryId || '').trim(),
    serviceName: String(data.serviceName || data.name || serviceId).trim(),
    serviceDescription: String(data.description || '').trim(),
    optionId: String(data.optionId || '').trim(),
    optionTitle: String(data.optionTitle || data.optionLabel || '').trim(),
    applicationMode: String(data.applicationMode || (data.optionId ? 'option' : 'service')).trim().toLowerCase(),
    offeringId: String(data.offeringId || docId).trim(),
    offeringStatus: String(data.status || 'pending').toLowerCase(),
    offeringActive: data.active !== false,
    offeringVerified: data.verified === true,
    approved: data.approved === true,
    approvalSource: String(data.approvalSource || '').trim(),
    verifiedByVerificationJobId: String(data.verifiedByVerificationJobId || '').trim(),
    photos: Array.isArray(data.photos) ? data.photos : [],
    pictures: Array.isArray(data.photos) ? data.photos : [],
    createdAt: data.createdAt || null,
    updatedAt: data.updatedAt || null,
  };
}

export async function updateHelperServiceStatus({
  uid,
  serviceId,
  serviceName = '',
  optionId = '',
  optionTitle = '',
  offeringId,
  updates = {},
}) {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const { db, firestoreModule } = clients;
  const { collection, doc, serverTimestamp, setDoc } = firestoreModule;
  const normalizedStatus = String(updates.status || '').trim().toLowerCase();
  const nextUpdates = {
    ...updates,
    ...(normalizedStatus === 'approved' ? { approved: true, verified: true, active: updates.active !== false } : {}),
    ...(normalizedStatus === 'rejected' ? { approved: false, verified: false, active: false } : {}),
    ...(normalizedStatus === 'approved' && !('approvalSource' in updates) ? { approvalSource: 'manual' } : {}),
    updatedAt: serverTimestamp(),
  };
  const targetOfferingId = offeringId || (optionId ? `${uid}_${serviceId}__${optionId}` : `${uid}_${serviceId}`);
  await setDoc(doc(db, 'helperServices', targetOfferingId), nextUpdates, { merge: true });
  const action = normalizedStatus === 'approved' ? 'approved'
    : normalizedStatus === 'rejected' ? 'declined'
      : normalizedStatus === 'pending' && updates.active === false ? 'paused'
        : updates.active === false ? 'paused' : '';
  const displayServiceName = optionTitle
    ? `${String(serviceName || serviceId || '').trim()} — ${String(optionTitle).trim()}`
    : String(serviceName || serviceId || '').trim();
  if (action) {
    const eventRef = doc(collection(db, 'helperServiceModerationEvents'));
    await setDoc(eventRef, {
      helperUid: String(uid || ''),
      serviceId: String(serviceId || ''),
      serviceName: displayServiceName,
      optionId: String(optionId || ''),
      optionTitle: String(optionTitle || ''),
      action,
      offeringId: String(targetOfferingId),
      status: 'pending',
      createdAt: serverTimestamp(),
    });
  }
  await reconcileOpenServiceRequests({
    reason: 'admin_helper_service_status_updated',
    touchedServiceIds: [serviceId],
  }).catch(() => null);
  return getUserProfile(uid);
}

export async function bulkUpdateHelperServiceStatus({
  uid,
  serviceId,
  serviceName = '',
  offerings = [],
  updates = { status: 'approved', active: true, verified: true },
}) {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const { db, firestoreModule } = clients;
  const { collection, doc, serverTimestamp, setDoc } = firestoreModule;
  const normalizedStatus = String(updates.status || '').trim().toLowerCase();
  const list = Array.isArray(offerings) ? offerings.filter((item) => item?.offeringId) : [];
  if (!list.length) return getUserProfile(uid);

  const nextUpdates = {
    ...updates,
    ...(normalizedStatus === 'approved' ? { approved: true, verified: true, active: updates.active !== false } : {}),
    ...(normalizedStatus === 'rejected' ? { approved: false, verified: false, active: false } : {}),
    ...(normalizedStatus === 'approved' && !('approvalSource' in updates) ? { approvalSource: 'manual' } : {}),
    updatedAt: serverTimestamp(),
  };

  await Promise.all(
    list.map((item) => setDoc(doc(db, 'helperServices', item.offeringId), nextUpdates, { merge: true })),
  );

  const action = normalizedStatus === 'approved' ? 'approved'
    : normalizedStatus === 'rejected' ? 'declined'
      : updates.active === false ? 'paused' : '';
  if (action) {
    const eventRef = doc(collection(db, 'helperServiceModerationEvents'));
    const optionSummary = list.map((item) => item.optionTitle).filter(Boolean);
    const displayServiceName = optionSummary.length > 0
      ? `${String(serviceName || serviceId || '').trim()} (${optionSummary.length} option${optionSummary.length === 1 ? '' : 's'})`
      : String(serviceName || serviceId || '').trim();
    await setDoc(eventRef, {
      helperUid: String(uid || ''),
      serviceId: String(serviceId || ''),
      serviceName: displayServiceName,
      bulkOptionIds: list.map((item) => String(item.optionId || '')).filter(Boolean),
      action,
      offeringId: String(list[0].offeringId),
      status: 'pending',
      createdAt: serverTimestamp(),
    });
  }

  await reconcileOpenServiceRequests({
    reason: 'admin_helper_service_bulk_status_updated',
    touchedServiceIds: [serviceId],
  }).catch(() => null);
  return getUserProfile(uid);
}

export async function removeHelperServiceOffering({ uid, serviceId, serviceName = '', optionId = '', optionTitle = '', offeringId }) {
  const clients = await getFirebaseClients();
  if (!clients) throw new Error('Firebase is not configured for the admin app.');
  const { db, firestoreModule } = clients;
  const { collection, deleteDoc, doc, serverTimestamp, setDoc } = firestoreModule;
  const targetOfferingId = offeringId || (optionId ? `${uid}_${serviceId}__${optionId}` : `${uid}_${serviceId}`);
  await deleteDoc(doc(db, 'helperServices', targetOfferingId));
  const displayServiceName = optionTitle
    ? `${String(serviceName || serviceId || '').trim()} — ${String(optionTitle).trim()}`
    : String(serviceName || serviceId || '').trim();
  const eventRef = doc(collection(db, 'helperServiceModerationEvents'));
  await setDoc(eventRef, {
    helperUid: String(uid || ''),
    serviceId: String(serviceId || ''),
    serviceName: displayServiceName,
    optionId: String(optionId || ''),
    optionTitle: String(optionTitle || ''),
    action: 'removed',
    offeringId: String(targetOfferingId),
    status: 'pending',
    createdAt: serverTimestamp(),
  });
  await reconcileOpenServiceRequests({
    reason: 'admin_helper_service_removed',
    touchedServiceIds: [serviceId],
  }).catch(() => null);
  return getUserProfile(uid);
}

async function loadHelperServiceRows(profiles = []) {
  const clients = await getFirebaseClients();
  if (!clients) return [];
  const { db, firestoreModule } = clients;
  const { collection, getDocs } = firestoreModule;
  const helperProfilesById = new Map((Array.isArray(profiles) ? profiles : []).map((profile) => [profile.uid, profile]));
  const snapshot = await getDocs(collection(db, 'helperServices'));
  return snapshot.docs
    .map((docSnap) => normalizeHelperServiceOfferingRow(docSnap.id, docSnap.data(), helperProfilesById))
    .filter((row) => row.helperUid);
}

export function flattenProviderServices(profiles = []) {
  return (Array.isArray(profiles) ? profiles : []).flatMap((profile) => Array.isArray(profile.helperServiceRows) ? profile.helperServiceRows : []);
}

function normalizeTimestampValue(value) {
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.seconds === 'number') return value.seconds * 1000;
  const parsed = Date.parse(String(value || '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function listRecentServiceRequests(maxResults = 150) {
  const clients = await getFirebaseClients();
  if (!clients) return [];
  const { db, firestoreModule } = clients;
  const { collection, getDocs, limit, orderBy, query } = firestoreModule;
  const safeLimit = Math.max(10, Math.min(250, Number(maxResults) || 150));

  let snapshot;
  try {
    snapshot = await getDocs(
      query(collection(db, 'serviceRequests'), orderBy('updatedAt', 'desc'), limit(safeLimit)),
    );
  } catch {
    snapshot = await getDocs(query(collection(db, 'serviceRequests'), limit(safeLimit)));
  }

  return snapshot.docs
    .map((docSnap) => {
      const data = docSnap.data() || {};
      const totalAmount = Number(
        data.totalAmount
        ?? data.finalTotal
        ?? data.quotedTotal
        ?? data.pricingSnapshot?.total
        ?? 0,
      );
      return {
        id: docSnap.id,
        customerId: String(data.customerId || data.customerUid || '').trim(),
        originIdentityId: String(data.originIdentityId || '').trim(),
        customerName: String(data.customerName || data.customerDisplayName || '').trim(),
        customerPhone: String(data.customerPhone || data.customerPhoneNumber || '').trim(),
        helperId: String(data.helperAssignment?.helperId || data.acceptedHelperId || data.helperId || '').trim(),
        helperName: String(data.helperAssignment?.helperName || data.helperName || '').trim(),
        serviceId: String(data.selectedPackageId || data.serviceIds?.[0] || data.serviceId || '').trim(),
        categoryId: String(data.categoryId || '').trim(),
        serviceName: String(data.serviceName || data.pricingSnapshot?.serviceLabel || data.categoryName || data.categoryId || 'Service request').trim(),
        selectedOptionTitle: String(data.selectedOptionTitle || data.optionTitle || '').trim(),
        status: String(data.status || 'unknown').trim().toLowerCase(),
        paymentStatus: String(data.paymentStatus || '').trim().toLowerCase(),
        totalAmount: Number.isFinite(totalAmount) ? totalAmount : 0,
        serviceAddress: String(data.serviceAddress || data.location?.address || '').trim(),
        createdAtMs: normalizeTimestampValue(data.createdAtMs || data.createdAt),
        updatedAtMs: normalizeTimestampValue(data.updatedAtMs || data.updatedAt || data.createdAt),
      };
    })
    .sort((left, right) => (right.updatedAtMs || right.createdAtMs) - (left.updatedAtMs || left.createdAtMs));
}

export async function listHelperWalletSummaries() {
  const clients = await getFirebaseClients();
  if (!clients) return new Map();
  const { db, firestoreModule } = clients;
  const { collection, getDocs } = firestoreModule;
  const snapshot = await getDocs(collection(db, 'helperWallets'));
  const byId = new Map();
  snapshot.docs.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const balanceMinor = Number(data.balanceMinor);
    const balance = Number.isFinite(balanceMinor)
      ? Number((balanceMinor / 100).toFixed(2))
      : Number(data.balance || 0);
    byId.set(docSnap.id, {
      helperId: docSnap.id,
      balance: Number.isFinite(balance) ? balance : 0,
      balanceMinor: Number.isFinite(balanceMinor) ? balanceMinor : Math.round((Number(data.balance || 0)) * 100),
      currency: String(data.currency || 'ZAR').trim() || 'ZAR',
      reconciliationBlocked: data.reconciliationBlocked === true,
      updatedAtMs: normalizeTimestampValue(data.updatedAtMs || data.updatedAt),
    });
  });
  return byId;
}

export async function listRatingAccountSummaries() {
  const clients = await getFirebaseClients();
  if (!clients) return new Map();
  const { db, firestoreModule } = clients;
  const { collection, getDocs } = firestoreModule;
  const snapshot = await getDocs(collection(db, 'ratingAccounts'));
  const byId = new Map();
  snapshot.docs.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const overallAverage = Number(data.overallAverage || 0);
    const overallCount = Number(data.overallCount || 0);
    byId.set(docSnap.id, {
      overallAverage: Number.isFinite(overallAverage) ? overallAverage : 0,
      overallCount: Number.isFinite(overallCount) ? overallCount : 0,
    });
  });
  return byId;
}

export async function listRewardAccountSummaries() {
  const clients = await getFirebaseClients();
  if (!clients) return new Map();
  const { db, firestoreModule } = clients;
  const { collection, getDocs } = firestoreModule;
  const snapshot = await getDocs(collection(db, 'rewardAccounts'));
  const byId = new Map();
  snapshot.docs.forEach((docSnap) => {
    const data = docSnap.data() || {};
    byId.set(docSnap.id, {
      pointsBalance: Number(data.pointsBalance ?? data.points ?? 0) || 0,
      membershipLevel: String(data.membership?.currentLevel || '').trim(),
      eligibleCompletedPaidBookings: Number(data.eligibleCompletedPaidBookings || 0) || 0,
      eligibleCompletedPaidJobs: Number(data.eligibleCompletedPaidJobs || 0) || 0,
    });
  });
  return byId;
}

export async function listSupportTicketSummaries(maxResults = 60) {
  const clients = await getFirebaseClients();
  if (!clients) return [];
  const { db, firestoreModule } = clients;
  const { collection, getDocs, limit, orderBy, query } = firestoreModule;
  const safeLimit = Math.max(10, Math.min(100, Number(maxResults) || 60));
  let snapshot;
  try {
    snapshot = await getDocs(
      query(collection(db, 'supportTickets'), orderBy('updatedAt', 'desc'), limit(safeLimit)),
    );
  } catch {
    snapshot = await getDocs(query(collection(db, 'supportTickets'), limit(safeLimit)));
  }
  return snapshot.docs.map((docSnap) => {
    const data = docSnap.data() || {};
    return {
      id: docSnap.id,
      status: String(data.status || 'open').trim().toLowerCase(),
      subject: String(data.subject || data.lastMessagePreview || 'Support ticket').trim(),
      customerName: String(data.customerName || data.phoneNumber || data.identityId || 'Customer').trim(),
      updatedAtMs: normalizeTimestampValue(data.updatedAtMs || data.updatedAt || data.createdAt),
    };
  });
}

export async function listServiceCatalogSummaries() {
  const clients = await getFirebaseClients();
  if (!clients) return { total: 0, active: 0, approved: 0, pendingApproval: 0, optionCount: 0 };
  const { db, firestoreModule } = clients;
  const { collection, getDocs } = firestoreModule;
  const snapshot = await getDocs(collection(db, 'serviceCatalog'));
  let total = 0;
  let active = 0;
  let approved = 0;
  let pendingApproval = 0;
  let optionCount = 0;
  snapshot.docs.forEach((docSnap) => {
    const data = docSnap.data() || {};
    total += 1;
    if (data.active !== false) active += 1;
    if (data.approved !== false) approved += 1;
    else pendingApproval += 1;
    if (Array.isArray(data.options)) optionCount += data.options.length;
  });
  return { total, active, approved, pendingApproval, optionCount };
}

export async function listWhatsAppThreadsDirectory() {
  const clients = await getFirebaseClients();
  if (!clients) {
    return {
      threads: [],
      customers: [],
      helpers: [],
      whatsappIdentities: [],
      whatsappConversations: [],
      recentMessages: [],
    };
  }

  const { db, firestoreModule } = clients;
  const { collection, getDocs, limit, orderBy, query } = firestoreModule;

  const [customersRes, helpersRes, waRes, messagesRes] = await Promise.allSettled([
    listCustomerProfiles(),
    listHelperProfiles(),
    loadWhatsAppContext(db, firestoreModule),
    getDocs(query(collection(db, 'whatsappMessages'), orderBy('createdAt', 'desc'), limit(180)))
      .catch(() => getDocs(query(collection(db, 'whatsappMessages'), limit(180)))),
  ]);

  const customers = customersRes.status === 'fulfilled' ? customersRes.value : [];
  const helpers = helpersRes.status === 'fulfilled' ? helpersRes.value : [];
  const waContext = waRes.status === 'fulfilled'
    ? waRes.value
    : { whatsappIdentities: [], whatsappConversations: [] };
  const recentMessages = messagesRes.status === 'fulfilled'
    ? messagesRes.value.docs.map((item) => ({ id: item.id, ...item.data() }))
    : [];

  const threads = buildWhatsAppThreadSummaries({
    customers,
    helpers,
    whatsappIdentities: waContext.whatsappIdentities,
    whatsappConversations: waContext.whatsappConversations,
    recentMessages,
  });

  return {
    threads,
    customers,
    helpers,
    whatsappIdentities: waContext.whatsappIdentities,
    whatsappConversations: waContext.whatsappConversations,
    recentMessages,
  };
}

export async function subscribeToWhatsAppConversations(onConversations, onError) {
  const clients = await getFirebaseClients();
  if (!clients) return () => {};

  const { db, firestoreModule } = clients;
  const { collection, onSnapshot } = firestoreModule;

  return onSnapshot(
    collection(db, 'whatsappConversations'),
    (snapshot) => {
      const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
      onConversations(items);
    },
    (error) => {
      if (typeof onError === 'function') onError(error);
    },
  );
}

export async function subscribeToParticipantWhatsAppConversation(
  {
    identityId = '',
    guestPrincipalId = '',
    participantUid = '',
    maxMessages = 250,
  } = {},
  onUpdate,
  onError,
) {
  const clients = await getFirebaseClients();
  if (!clients) return () => {};

  const safeIdentityId = String(identityId || '').trim();
  const safeGuestId = String(guestPrincipalId || '').trim();
  const safeUid = String(participantUid || '').trim();
  if (!safeIdentityId && !safeGuestId && !safeUid) {
    onUpdate({
      conversation: null,
      messages: [],
      rawMessageCount: 0,
    });
    return () => {};
  }

  const { db, firestoreModule } = clients;
  const { collection, doc, limit, onSnapshot, orderBy, query, where } = firestoreModule;
  const safeLimit = Math.max(20, Math.min(400, Number(maxMessages) || 250));

  let active = true;
  let currentConversation = null;
  let currentDocs = [];
  let unsubConversation = () => {};
  let unsubMessages = () => {};
  let usedFallbackMessagesQuery = false;

  const emit = () => {
    if (!active || typeof onUpdate !== 'function') return;
    onUpdate({
      conversation: currentConversation,
      messages: mergeWhatsAppTranscript({
        messageDocs: currentDocs,
        conversation: currentConversation,
      }),
      rawMessageCount: currentDocs.length,
    });
  };

  if (safeIdentityId) {
    unsubConversation = onSnapshot(
      doc(db, 'whatsappConversations', safeIdentityId),
      (snap) => {
        currentConversation = snap.exists() ? { id: snap.id, ...snap.data() } : null;
        emit();
      },
      (error) => {
        if (typeof onError === 'function') onError(error);
      },
    );
  }

  const attachMessagesListener = (ordered = true) => {
    unsubMessages();
    const filterField = safeIdentityId
      ? 'identityId'
      : safeGuestId
        ? 'guestPrincipalId'
        : 'participantUid';
    const filterValue = safeIdentityId || safeGuestId || safeUid;

    const q = ordered && filterField === 'identityId'
      ? query(
        collection(db, 'whatsappMessages'),
        where(filterField, '==', filterValue),
        orderBy('createdAt', 'desc'),
        limit(safeLimit),
      )
      : query(
        collection(db, 'whatsappMessages'),
        where(filterField, '==', filterValue),
        limit(safeLimit),
      );

    unsubMessages = onSnapshot(
      q,
      (snapshot) => {
        currentDocs = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
        emit();
      },
      (error) => {
        if (ordered && !usedFallbackMessagesQuery) {
          usedFallbackMessagesQuery = true;
          attachMessagesListener(false);
          return;
        }
        if (typeof onError === 'function') onError(error);
      },
    );
  };

  attachMessagesListener(true);

  return () => {
    active = false;
    unsubConversation();
    unsubMessages();
  };
}

export async function fetchOlderWhatsAppConversationHistory({
  identityId = '',
  cursor = '',
  pageSize = 60,
} = {}) {
  const safeIdentityId = String(identityId || '').trim();
  if (!safeIdentityId) {
    return { messages: [], nextCursor: '', hasMore: false };
  }
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }
  const call = clients.httpsCallable(clients.functions, 'getWhatsAppConversationHistory');
  const result = await call({
    identityId: safeIdentityId,
    pageSize,
    cursor,
  });
  return result.data || { messages: [], nextCursor: '', hasMore: false };
}

export const ADMIN_ATTACHMENT_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.txt,.doc,.docx';

const ADMIN_ATTACHMENT_SIZE_LIMITS = {
  'image/jpeg': 5 * 1024 * 1024,
  'image/png': 5 * 1024 * 1024,
  'image/webp': 5 * 1024 * 1024,
  'application/pdf': 10 * 1024 * 1024,
  'text/plain': 2 * 1024 * 1024,
  'application/msword': 10 * 1024 * 1024,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 10 * 1024 * 1024,
};

const EXTENSION_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export function createClientReplyId(prefix = 'adm') {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) return `${prefix}_${randomUuid.replace(/-/g, '')}`;
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export async function fileToAdminAttachmentPayload(file) {
  if (!file) return null;
  const filename = String(file.name || 'attachment').trim();
  const ext = filename.includes('.') ? filename.split('.').pop().toLowerCase() : '';
  const declaredMime = String(file.type || '').split(';')[0].trim().toLowerCase();
  const mimeType = ADMIN_ATTACHMENT_SIZE_LIMITS[declaredMime]
    ? declaredMime
    : (EXTENSION_TO_MIME[ext] || '');

  const maxBytes = ADMIN_ATTACHMENT_SIZE_LIMITS[mimeType];
  if (!mimeType || !maxBytes) {
    throw new Error('Unsupported file type. Use JPG, PNG, WEBP, PDF, TXT, DOC, or DOCX.');
  }
  if (!file.size || file.size > maxBytes) {
    throw new Error(`"${filename}" exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
  }

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to read the selected file.'));
    reader.readAsDataURL(file);
  });

  const commaIdx = dataUrl.indexOf(',');
  const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  if (!base64Data) {
    throw new Error('Selected attachment is empty.');
  }

  return {
    filename,
    mimeType,
    size: Number(file.size || 0),
    base64Data,
  };
}

export async function sendAdminDirectWhatsAppMessage({
  ticketId = '',
  identityId = '',
  targetUid = '',
  guestPrincipalId = '',
  requestId = '',
  replyId = '',
  text = '',
  attachment = null,
  templateKind = 'auto',
  contextLabel = '',
  referenceCode = '',
  caseSubject = '',
  statusSummary = '',
} = {}) {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }
  const call = clients.httpsCallable(clients.functions, 'sendAdminDirectWhatsAppMessage');
  const resolvedReplyId = String(replyId || '').trim() || createClientReplyId('adm');
  const result = await call({
    ...(ticketId ? { ticketId: String(ticketId).trim() } : {}),
    ...(identityId ? { identityId: String(identityId).trim() } : {}),
    ...(targetUid ? { targetUid: String(targetUid).trim() } : {}),
    ...(guestPrincipalId ? { guestPrincipalId: String(guestPrincipalId).trim() } : {}),
    ...(requestId ? { requestId: String(requestId).trim() } : {}),
    replyId: resolvedReplyId,
    text: String(text || '').trim(),
    ...(attachment ? { attachment } : {}),
    ...(templateKind ? { templateKind } : {}),
    ...(contextLabel ? { contextLabel: String(contextLabel).trim() } : {}),
    ...(referenceCode ? { referenceCode: String(referenceCode).trim() } : {}),
    ...(caseSubject ? { caseSubject: String(caseSubject).trim() } : {}),
    ...(statusSummary ? { statusSummary: String(statusSummary).trim() } : {}),
  });
  return result.data || null;
}

export async function reviewWhatsAppSafetyCase({
  ticketId = '',
  decision = '',
  adminNotes = '',
  notifyParticipant = true,
} = {}) {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }
  const call = clients.httpsCallable(clients.functions, 'reviewWhatsAppSafetyCase');
  const result = await call({
    ticketId: String(ticketId || '').trim(),
    decision: String(decision || '').trim().toLowerCase(),
    adminNotes: String(adminNotes || '').trim(),
    notifyParticipant: notifyParticipant !== false,
  });
  return result.data || null;
}

export async function getWhatsAppSupportMediaUrl({ ticketId = '', messageId = '' } = {}) {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }
  const call = clients.httpsCallable(clients.functions, 'getWhatsAppSupportMediaUrl');
  const result = await call({
    ticketId: String(ticketId || '').trim(),
    messageId: String(messageId || '').trim(),
  });
  return result.data || null;
}
