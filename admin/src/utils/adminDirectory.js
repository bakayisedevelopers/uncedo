export function normalizeRole(value) {
  return String(value || '').trim().toLowerCase();
}

export function canonicalRole(value) {
  const role = normalizeRole(value);
  if (!role) return '';
  if (role === 'provider' || role === 'tutor' || role === 'helper') return 'helper';
  if (role === 'student' || role === 'customer' || role === 'client') return 'customer';
  if (role === 'admin' || role === 'superadmin' || role === 'super_admin') return 'admin';
  return role;
}

export function normalizeWhatsAppPhone(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const compact = raw.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(compact)) {
    return compact;
  }
  const digits = compact.replace(/[^0-9]/g, '');
  if (digits.length >= 8 && digits.length <= 15) {
    return `+${digits}`;
  }
  return '';
}

export function collectRoles(profile = {}) {
  return new Set([
    canonicalRole(profile.role),
    canonicalRole(profile.activeRole),
    ...(Array.isArray(profile.roles) ? profile.roles.map(canonicalRole) : []),
  ].filter(Boolean));
}

export function inferRolesFromShape(profile = {}) {
  const roles = collectRoles(profile);
  const helperProfile = profile.helperProfile || profile.providerProfile || {};
  const customerProfile = profile.customerProfile || profile.studentProfile || {};

  if (profile.admin === true || profile.isAdmin === true) {
    roles.add('admin');
  }

  const hasHelperSignals = Boolean(
    profile.agreement
    || profile.payout
    || profile.onlineStatus
    || profile.verificationStatus
    || profile.policeClearanceStatus
    || profile.locationSharingEnabled !== undefined
    || profile.providerType
    || helperProfile.providerType
    || helperProfile.businessName
  );

  const hasCustomerSignals = Boolean(
    profile.wallet
    || profile.freeMinutesRemaining !== undefined
    || profile.referralSlug
    || customerProfile.accountType
    || customerProfile.customerType
    || customerProfile.serviceAddress
    || customerProfile.discoverySource
    || (Array.isArray(customerProfile.preferredServiceCategories) && customerProfile.preferredServiceCategories.length > 0)
  );

  if (hasHelperSignals) {
    roles.add('helper');
  }

  if (hasCustomerSignals) {
    roles.add('customer');
  }

  return roles;
}

export function isStrictCustomerProfile(profile = {}) {
  const uid = String(profile.uid || '').trim();
  const id = String(profile.id || '').trim();
  if (uid.startsWith('guest_') || id.startsWith('guest_')) return false;
  if (profile.admin === true || profile.isAdmin === true) return false;

  const roles = inferRolesFromShape(profile);
  if (roles.has('helper') || roles.has('admin')) return false;
  return roles.has('customer');
}

export function isStrictHelperProfile(profile = {}) {
  const uid = String(profile.uid || '').trim();
  const id = String(profile.id || '').trim();
  if (uid.startsWith('guest_') || id.startsWith('guest_')) return false;
  const roles = inferRolesFromShape(profile);
  if (!roles.has('helper')) return false;
  const explicitHelper = [
    canonicalRole(profile.role),
    canonicalRole(profile.activeRole),
    ...(Array.isArray(profile.roles) ? profile.roles.map(canonicalRole) : []),
  ].includes('helper');
  if (roles.has('admin') && !explicitHelper) return false;
  return true;
}

export function profileMatchesGroup(profile, groupName) {
  const roles = inferRolesFromShape(profile);
  if (groupName === 'customer') return isStrictCustomerProfile(profile);
  if (groupName === 'helper') return isStrictHelperProfile(profile);
  if (groupName === 'admin') return roles.has('admin') || profile.admin === true || profile.isAdmin === true;
  return roles.has(canonicalRole(groupName));
}

export function normalizeAdminProfile(profile = {}) {
  const helperProfile = profile.helperProfile || profile.providerProfile || {};
  const customerProfile = profile.customerProfile || profile.studentProfile || {};
  const inferredRoles = inferRolesFromShape(profile);
  const role = canonicalRole(profile.role) || canonicalRole(profile.activeRole) || [...inferredRoles][0] || '';
  const activeRole = canonicalRole(profile.activeRole) || role;

  return {
    ...profile,
    uid: profile.uid || profile.id || '',
    fullName: String(profile.fullName || profile.displayName || '').trim(),
    displayName: String(profile.displayName || profile.fullName || '').trim(),
    email: String(profile.email || '').trim(),
    role,
    activeRole,
    roles: Array.from(inferredRoles),
    providerType: String(profile.providerType || helperProfile.providerType || '').trim().toLowerCase(),
    businessName: String(profile.businessName || helperProfile.businessName || '').trim(),
    city: String(profile.city || helperProfile.city || '').trim(),
    homeAddress: String(profile.homeAddress || helperProfile.homeAddress || '').trim(),
    phoneNumber: String(profile.phoneNumber || helperProfile.phoneNumber || '').trim(),
    suspended: Boolean(profile.suspended ?? helperProfile.suspended ?? false),
    blocked: Boolean(profile.blocked ?? helperProfile.blocked ?? false),
    matchingFrozen: Boolean(profile.matchingFrozen ?? helperProfile.matchingFrozen ?? false),
    dispatchPaused: Boolean(profile.dispatchPaused ?? helperProfile.dispatchPaused ?? false),
    suspensionReason: String(profile.suspensionReason || helperProfile.suspensionReason || '').trim(),
    suspensionCaseId: String(profile.suspensionCaseId || helperProfile.suspensionCaseId || '').trim(),
    suspensionNotes: String(profile.suspensionNotes || helperProfile.suspensionNotes || '').trim(),
    suspendedAtMs: Number(profile.suspendedAtMs || helperProfile.suspendedAtMs || 0) || 0,
    freezeReason: String(profile.freezeReason || helperProfile.freezeReason || '').trim(),
    freezeCaseId: String(profile.freezeCaseId || helperProfile.freezeCaseId || '').trim(),
    freezeTicketId: String(profile.freezeTicketId || helperProfile.freezeTicketId || '').trim(),
    isTester: Boolean(profile.isTester ?? helperProfile.isTester ?? false),
    verificationStatus: String(profile.verificationStatus || helperProfile.verificationStatus || '').trim().toLowerCase(),
    adminStatus: String(profile.adminStatus || helperProfile.adminStatus || '').trim().toLowerCase(),
    verifyingCustomer: Boolean(profile.verifyingCustomer === true),
    isGuest: Boolean(profile.isGuest),
    customerProfile: {
      ...(profile.customerProfile || {}),
      serviceAddress: String(customerProfile?.serviceAddress || '').trim(),
      businessName: String(customerProfile?.businessName || '').trim(),
      businessEmail: String(customerProfile?.businessEmail || '').trim(),
      businessCategory: String(customerProfile?.businessCategory || '').trim(),
      accountType: String(customerProfile?.accountType || '').trim(),
      customerType: String(customerProfile?.customerType || '').trim(),
      discoverySource: String(customerProfile?.discoverySource || '').trim(),
      preferredServiceCategories: Array.isArray(customerProfile?.preferredServiceCategories) ? customerProfile.preferredServiceCategories : [],
    },
    studentProfile: {
      ...(profile.studentProfile || {}),
      grade: customerProfile?.grade || profile.studentProfile?.grade || null,
      curriculum: String(customerProfile?.curriculum || profile.studentProfile?.curriculum || '').trim(),
      discoverySource: String(customerProfile?.discoverySource || profile.studentProfile?.discoverySource || '').trim(),
    },
  };
}

export function attachWhatsAppAccountMeta(profile = {}, {
  identitiesByUid = new Map(),
  identitiesById = new Map(),
  userLinksByUid = new Map(),
  conversationsByIdentityId = new Map(),
} = {}) {
  const uid = String(profile.uid || profile.id || '').trim();
  const userLink = userLinksByUid.get(uid) || null;
  const uidIdentities = identitiesByUid.get(uid) || [];
  const linkedByLinkDoc = userLink?.identityId ? identitiesById.get(String(userLink.identityId)) : null;
  const candidateIdentities = [...uidIdentities, ...(linkedByLinkDoc ? [linkedByLinkDoc] : [])].filter(Boolean);
  const identity = candidateIdentities.sort((a, b) => {
    const aScore = (a.verifiedAt ? 2 : 0) + (Number(a.lastSeenAtMs || 0) > 0 ? 1 : 0);
    const bScore = (b.verifiedAt ? 2 : 0) + (Number(b.lastSeenAtMs || 0) > 0 ? 1 : 0);
    if (bScore !== aScore) return bScore - aScore;
    return Number(b.lastSeenAtMs || 0) - Number(a.lastSeenAtMs || 0);
  })[0] || null;

  const identityId = String(identity?.id || userLink?.identityId || profile.identityId || '').trim();
  const conversation = identityId ? conversationsByIdentityId.get(identityId) || null : null;

  const whatsappPhoneNumber = normalizeWhatsAppPhone(
    identity?.whatsappPhoneNumber
    || identity?.waId
    || profile.whatsappPhoneNumber
    || profile.whatsappPhone
    || '',
  );

  const hasIdentityRecord = Boolean(identity || userLink);
  const hasProfileVerification = Boolean(profile.whatsappVerifiedAt);
  const whatsappPhoneExists = Boolean(whatsappPhoneNumber);
  const whatsappLinked = Boolean(
    !profile.isGuest
    && whatsappPhoneExists
    && (hasIdentityRecord || hasProfileVerification || Boolean(normalizeWhatsAppPhone(profile.whatsappPhoneNumber || profile.whatsappPhone))),
  );
  const whatsappVerified = Boolean(identity?.verifiedAt || profile.whatsappVerifiedAt);
  const whatsappGuestPrincipalIds = [...new Set([
    ...(Array.isArray(profile.whatsappGuestPrincipalIds) ? profile.whatsappGuestPrincipalIds : []),
    identity?.guestPrincipalId,
    userLink?.guestPrincipalId,
  ].map((item) => String(item || '').trim()).filter(Boolean))];

  return {
    ...profile,
    isGuest: Boolean(profile.isGuest),
    verifyingCustomer: Boolean(profile.verifyingCustomer === true || identity?.verifyingCustomer === true),
    accountOrigin: profile.isGuest ? 'whatsapp_guest' : 'firebase',
    identityId,
    whatsappIdentityExists: hasIdentityRecord,
    whatsappPhoneExists,
    whatsappLinked,
    whatsappVerified,
    whatsappPhoneNumber,
    whatsappProfileName: String(identity?.profileName || profile.whatsappProfileName || '').trim(),
    whatsappPreferredName: String(
      identity?.preferredName
      || profile.whatsappPreferredName
      || conversation?.whatsappOnboarding?.preferredName
      || '',
    ).trim(),
    whatsappNotificationsEnabled: identity?.whatsappNotificationsEnabled ?? profile.whatsappNotificationsEnabled ?? null,
    whatsappLastSeenAtMs: Number(identity?.lastSeenAtMs || conversation?.lastMessageAtMs || profile.whatsappLastSeenAtMs || 0) || 0,
    whatsappLinkedAt: userLink?.linkedAt || identity?.verifiedAt || profile.whatsappVerifiedAt || null,
    activeSupportTicketId: String(conversation?.activeSupportTicketId || profile.activeSupportTicketId || '').trim(),
    activeServiceRequestId: String(conversation?.activeServiceRequestId || profile.activeServiceRequestId || '').trim(),
    whatsappGuestPrincipalIds,
  };
}

export function buildWhatsAppMaps({
  whatsappIdentities = [],
  whatsappUserLinks = [],
  whatsappConversations = [],
} = {}) {
  const identitiesById = new Map();
  const identitiesByUid = new Map();
  const userLinksByUid = new Map();
  const conversationsByIdentityId = new Map();

  (Array.isArray(whatsappIdentities) ? whatsappIdentities : []).forEach((doc) => {
    const id = String(doc?.id || doc?.identityId || '').trim();
    if (!id) return;
    const item = { ...doc, id };
    identitiesById.set(id, item);
    const linkedUid = String(item.linkedFirebaseUid || '').trim();
    if (linkedUid) {
      if (!identitiesByUid.has(linkedUid)) identitiesByUid.set(linkedUid, []);
      identitiesByUid.get(linkedUid).push(item);
    }
  });

  (Array.isArray(whatsappUserLinks) ? whatsappUserLinks : []).forEach((doc) => {
    const uid = String(doc?.uid || doc?.id || '').trim();
    if (!uid) return;
    userLinksByUid.set(uid, { ...doc, uid });
  });

  (Array.isArray(whatsappConversations) ? whatsappConversations : []).forEach((doc) => {
    const id = String(doc?.identityId || doc?.id || '').trim();
    if (!id) return;
    conversationsByIdentityId.set(id, { ...doc, id });
  });

  return {
    identitiesById,
    identitiesByUid,
    userLinksByUid,
    conversationsByIdentityId,
  };
}

export function buildGuestCustomerProfile({
  identity = {},
  conversation = null,
  guestUserDoc = null,
} = {}) {
  const identityId = String(identity.id || identity.identityId || '').trim();
  const guestPrincipalId = String(
    identity.guestPrincipalId
    || guestUserDoc?.uid
    || guestUserDoc?.id
    || (identityId ? `guest_${identityId}` : ''),
  ).trim();
  if (!guestPrincipalId) return null;

  const onboarding = conversation?.whatsappOnboarding || {};
  const whatsappPhoneNumber = normalizeWhatsAppPhone(
    identity.whatsappPhoneNumber || identity.waId || guestUserDoc?.whatsappPhoneNumber || guestUserDoc?.phoneNumber || '',
  );
  const preferredName = String(identity.preferredName || onboarding.preferredName || guestUserDoc?.whatsappPreferredName || '').trim();
  const profileName = String(identity.profileName || guestUserDoc?.whatsappProfileName || '').trim();
  const displayName = String(
    guestUserDoc?.fullName
    || guestUserDoc?.displayName
    || preferredName
    || profileName
    || whatsappPhoneNumber
    || 'WhatsApp Guest',
  ).trim();
  const homeAddress = String(
    guestUserDoc?.homeAddress
    || identity.homeAddress
    || onboarding.homeAddress
    || '',
  ).trim();
  const serviceAddress = String(
    guestUserDoc?.customerProfile?.serviceAddress
    || homeAddress
    || '',
  ).trim();

  return normalizeAdminProfile({
    ...(guestUserDoc || {}),
    uid: guestPrincipalId,
    id: guestPrincipalId,
    identityId,
    isGuest: true,
    verifyingCustomer: Boolean(guestUserDoc?.verifyingCustomer === true || identity.verifyingCustomer === true),
    accountOrigin: 'whatsapp_guest',
    fullName: displayName,
    displayName,
    email: String(guestUserDoc?.email || '').trim(),
    phoneNumber: whatsappPhoneNumber,
    whatsappPhoneNumber,
    whatsappLinked: false,
    whatsappVerified: Boolean(identity.verifiedAt),
    whatsappIdentityExists: Boolean(identityId),
    whatsappPhoneExists: Boolean(whatsappPhoneNumber),
    whatsappProfileName: profileName,
    whatsappPreferredName: preferredName,
    whatsappOnboardingStage: String(onboarding.stage || '').trim(),
    whatsappNotificationsEnabled: identity.whatsappNotificationsEnabled ?? null,
    whatsappLastSeenAtMs: Number(identity.lastSeenAtMs || conversation?.lastMessageAtMs || 0) || 0,
    activeSupportTicketId: String(conversation?.activeSupportTicketId || '').trim(),
    activeServiceRequestId: String(conversation?.activeServiceRequestId || '').trim(),
    whatsappGuestPrincipalIds: [guestPrincipalId],
    homeAddress,
    role: 'customer',
    activeRole: 'guest',
    roles: ['guest', 'customer'],
    wallet: guestUserDoc?.wallet || { balance: 0, currency: 'ZAR' },
    suspended: Boolean(guestUserDoc?.suspended || identity.suspended),
    adminStatus: String(guestUserDoc?.adminStatus || (identity.suspended ? 'suspended' : 'active')).toLowerCase(),
    createdAt: identity.createdAt || guestUserDoc?.createdAt || null,
    updatedAt: identity.updatedAt || identity.lastSeenAtMs || conversation?.lastMessageAtMs || guestUserDoc?.updatedAt || identity.createdAt || null,
    customerProfile: {
      ...(guestUserDoc?.customerProfile || {}),
      serviceAddress,
      accountType: guestUserDoc?.customerProfile?.accountType || 'WhatsApp Guest',
      customerType: guestUserDoc?.customerProfile?.customerType || 'personal',
      discoverySource: guestUserDoc?.customerProfile?.discoverySource || 'WhatsApp',
    },
  });
}

export function buildCustomerDirectory({
  userDocs = [],
  whatsappIdentities = [],
  whatsappUserLinks = [],
  whatsappConversations = [],
} = {}) {
  const waMaps = buildWhatsAppMaps({
    whatsappIdentities,
    whatsappUserLinks,
    whatsappConversations,
  });

  const guestUserDocsById = new Map();
  const registeredUsers = [];

  (Array.isArray(userDocs) ? userDocs : []).forEach((raw) => {
    const uid = String(raw?.uid || raw?.id || '').trim();
    if (!uid) return;
    if (uid.startsWith('guest_')) {
      guestUserDocsById.set(uid, { ...raw, uid, id: uid });
      return;
    }
    const normalized = normalizeAdminProfile({ ...raw, uid });
    if (isStrictCustomerProfile(normalized)) {
      registeredUsers.push(attachWhatsAppAccountMeta(normalized, waMaps));
    }
  });

  const handledGuestIds = new Set();
  const guests = [];

  (Array.isArray(whatsappIdentities) ? whatsappIdentities : []).forEach((rawIdentity) => {
    const identityId = String(rawIdentity?.id || rawIdentity?.identityId || '').trim();
    if (!identityId) return;
    const identity = { ...rawIdentity, id: identityId };
    const linkedUid = String(identity.linkedFirebaseUid || '').trim();
    if (linkedUid) return;

    const identityRole = canonicalRole(identity.role);
    const conversation = waMaps.conversationsByIdentityId.get(identityId) || null;
    const onboardingRole = canonicalRole(conversation?.whatsappOnboarding?.role);
    if (identityRole === 'helper' || onboardingRole === 'helper') return;

    const guestPrincipalId = String(identity.guestPrincipalId || `guest_${identityId}`).trim();
    const guestUserDoc = guestUserDocsById.get(guestPrincipalId) || null;
    if (guestUserDoc?.debtTransferredToUid) return;

    handledGuestIds.add(guestPrincipalId);
    const guestProfile = buildGuestCustomerProfile({
      identity,
      conversation,
      guestUserDoc,
    });
    if (guestProfile) {
      guests.push(guestProfile);
    }
  });

  guestUserDocsById.forEach((guestDoc, guestPrincipalId) => {
    if (handledGuestIds.has(guestPrincipalId)) return;
    if (guestDoc?.debtTransferredToUid) return;
    const fallbackIdentityId = guestPrincipalId.replace(/^guest_/, '');
    const guestProfile = buildGuestCustomerProfile({
      identity: { id: fallbackIdentityId, guestPrincipalId },
      conversation: waMaps.conversationsByIdentityId.get(fallbackIdentityId) || null,
      guestUserDoc: guestDoc,
    });
    if (guestProfile) {
      guests.push(guestProfile);
    }
  });

  return [...registeredUsers, ...guests];
}

export function matchCustomerRequests(customer = {}, requests = []) {
  const uid = String(customer.uid || customer.id || '').trim();
  const identityId = String(customer.identityId || '').trim();
  const guestIds = new Set([
    ...(uid ? [uid] : []),
    ...(Array.isArray(customer.whatsappGuestPrincipalIds) ? customer.whatsappGuestPrincipalIds : []),
  ].map((item) => String(item || '').trim()).filter(Boolean));

  return (Array.isArray(requests) ? requests : []).filter((req) => {
    const reqCustomerId = String(req?.customerId || '').trim();
    const reqOriginIdentity = String(req?.originIdentityId || '').trim();
    if (reqCustomerId && guestIds.has(reqCustomerId)) return true;
    if (identityId && reqOriginIdentity && reqOriginIdentity === identityId) return true;
    return false;
  });
}
