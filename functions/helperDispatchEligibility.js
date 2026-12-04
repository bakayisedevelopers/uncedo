'use strict';

function normalizeDispatchToken(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeCatalogIdList(values = []) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => normalizeDispatchToken(value))
      .filter(Boolean),
  )];
}

function getHelperPayoutVerificationStatus(helper = {}) {
  return String(helper?.payout?.verificationStatus || helper?.payoutVerificationStatus || '').trim().toLowerCase();
}

function hasVerifiedHelperPayout(helper = {}) {
  return getHelperPayoutVerificationStatus(helper) === 'verified';
}

function normalizeHelperServiceOfferingDocument(offeringId = '', offering = {}) {
  const helperId = String(offering.helperId || '').trim();
  const serviceId = normalizeDispatchToken(offering.serviceId || '');
  const categoryId = normalizeDispatchToken(offering.categoryId || '');
  if (!helperId || !serviceId || !categoryId) return null;

  const optionId = normalizeDispatchToken(offering.optionId || '');
  const optionTitle = String(offering.optionTitle || offering.optionLabel || '').trim();
  const applicationMode = optionId
    ? 'option'
    : (String(offering.applicationMode || 'service').trim().toLowerCase() || 'service');

  return {
    offeringId: String(offering.offeringId || offeringId || (optionId ? `${helperId}_${serviceId}__${optionId}` : `${helperId}_${serviceId}`)).trim(),
    helperId,
    serviceId,
    categoryId,
    optionId,
    optionTitle,
    applicationMode,
    serviceName: String(offering.serviceName || offering.name || offering.label || serviceId).trim(),
    status: String(offering.status || 'pending').trim().toLowerCase(),
    active: offering.active !== false,
    approved: offering.approved === true || String(offering.status || '').toLowerCase() === 'approved',
    verified: offering.verified === true,
    photos: (Array.isArray(offering.photos) ? offering.photos : []).filter(Boolean),
    approvalSource: String(offering.approvalSource || '').trim().toLowerCase(),
    derivedFromBundleIds: normalizeCatalogIdList(offering.derivedFromBundleIds),
    createdAt: offering.createdAt || null,
    updatedAt: offering.updatedAt || null,
  };
}

function getApprovedActiveHelperServiceOfferings(offerings = []) {
  return (Array.isArray(offerings) ? offerings : []).filter((offering) => (
    offering.active !== false
    && offering.approved === true
    && offering.verified === true
    && String(offering.status || '').toLowerCase() === 'approved'
  ));
}

function getPendingActiveHelperServiceOfferings(offerings = []) {
  return (Array.isArray(offerings) ? offerings : []).filter((offering) => {
    const status = String(offering?.status || '').trim().toLowerCase();
    return offering?.active !== false
      && status === 'pending'
      && offering?.approved !== true;
  });
}

function hasCompletedHelperVerificationPrerequisites(helper = {}, { policeClearanceRequired = false } = {}) {
  const activeRole = String(helper?.activeRole || helper?.role || '').trim().toLowerCase();
  if (activeRole && activeRole !== 'helper') return false;

  const verificationStatus = String(helper?.verificationStatus || '').trim().toLowerCase();
  if (verificationStatus === 'rejected') return false;

  const isDispatchPaused = helper?.dispatchPaused === true || helper?.isDispatchPaused === true;
  const isMatchingFrozen = helper?.matchingFrozen === true || helper?.isMatchingFrozen === true;
  const isSuspendedOrBlocked = helper?.suspended === true
    || helper?.isSuspended === true
    || helper?.blocked === true
    || helper?.isBlocked === true
    || String(helper?.accountStatus || '').trim().toLowerCase() === 'pending_deletion';
  if (isDispatchPaused || isMatchingFrozen || isSuspendedOrBlocked) return false;

  const firstName = String(helper?.firstName || '').trim();
  const lastName = String(helper?.lastName || '').trim();
  const fullName = String(helper?.fullName || helper?.displayName || '').trim() || [firstName, lastName].filter(Boolean).join(' ');
  const hasName = Boolean(fullName && (firstName || fullName.split(/\s+/).length >= 1));

  const providerType = String(helper?.providerType || '').trim().toLowerCase();
  const hasProviderType = providerType === 'individual' || providerType === 'business';
  const businessName = String(helper?.businessName || '').trim();
  const hasBusinessName = providerType !== 'business' || Boolean(businessName);

  const addressText = String(helper?.homeAddress || helper?.address?.line1 || helper?.address?.fullAddress || helper?.city || '').trim();
  const hasAddress = addressText.length >= 2;

  const hasProfilePhoto = Boolean(String(helper?.profilePhoto || helper?.selfieUrl || '').trim());
  const payoutVerified = hasVerifiedHelperPayout(helper);

  const agreementAccepted = Boolean(
    helper?.agreement?.currentVersionAccepted === true
    || helper?.agreement?.acceptedCurrentVersion === true
    || String(helper?.agreement?.acceptedVersion || '').trim(),
  );

  const clearanceStatus = String(helper?.policeClearanceStatus || '').trim().toLowerCase();
  const clearanceOk = !policeClearanceRequired || clearanceStatus === 'approved';

  return Boolean(
    hasName
    && hasProviderType
    && hasBusinessName
    && hasAddress
    && hasProfilePhoto
    && payoutVerified
    && agreementAccepted
    && clearanceOk,
  );
}

function resolveRequestedServiceEntries(requestServiceIds = [], catalogIndex = null) {
  const entries = [];
  (Array.isArray(requestServiceIds) ? requestServiceIds : []).forEach((serviceId) => {
    const token = normalizeDispatchToken(serviceId);
    if (!token) return;
    const entry = catalogIndex?.byId?.get(token) || null;
    if (entry && !entries.some((item) => normalizeDispatchToken(item.id) === normalizeDispatchToken(entry.id))) {
      entries.push(entry);
    }
  });
  return entries;
}

function collectDispatchKeysForOfferings(offerings = [], catalogIndex = null) {
  const categoryIds = new Set();
  const serviceIds = new Set();
  const expandedServiceIds = new Set();
  const optionKeys = new Set();

  const hasStrictCatalog = catalogIndex?.byId instanceof Map;

  (Array.isArray(offerings) ? offerings : []).forEach((offering) => {
    const serviceToken = normalizeDispatchToken(offering.serviceId);
    const categoryToken = normalizeDispatchToken(offering.categoryId);
    const optionToken = normalizeDispatchToken(offering.optionId || '');
    const catalogEntry = hasStrictCatalog ? (catalogIndex.byId.get(serviceToken) || null) : null;
    if (hasStrictCatalog && (!catalogEntry || catalogEntry.active === false || catalogEntry.approved === false)) {
      return;
    }
    const catalogCategoryToken = normalizeDispatchToken(catalogEntry?.categoryId || categoryToken);
    const catalogOptions = Array.isArray(catalogEntry?.options) ? catalogEntry.options : [];
    const hasConfiguredOptions = catalogOptions.length > 0;
    const isUnifiedService = catalogEntry?.optionApplicationMode === 'unified';

    if (catalogCategoryToken) categoryIds.add(catalogCategoryToken);
    if (serviceToken) {
      serviceIds.add(serviceToken);
      expandedServiceIds.add(serviceToken);
    }
    (Array.isArray(catalogEntry?.includedServiceIds) ? catalogEntry.includedServiceIds : []).forEach((includedId) => {
      const includedToken = normalizeDispatchToken(includedId);
      if (includedToken) expandedServiceIds.add(includedToken);
    });

    if (serviceToken) {
      if (optionToken) {
        optionKeys.add(`${serviceToken}::${optionToken}`);
      } else if (hasConfiguredOptions && isUnifiedService) {
        optionKeys.add(`${serviceToken}::__unified__`);
        catalogOptions.forEach((opt) => {
          const optToken = normalizeDispatchToken(opt?.id || '');
          if (optToken) optionKeys.add(`${serviceToken}::${optToken}`);
        });
      } else if (!hasConfiguredOptions) {
        optionKeys.add(`${serviceToken}::__legacy__`);
      }
      // Note: When hasConfiguredOptions && !isUnifiedService && !optionToken,
      // legacy service-wide approval does not grant option keys by default.
    }
  });

  return {
    categoryIds: [...categoryIds],
    serviceIds: [...serviceIds],
    expandedServiceIds: [...expandedServiceIds],
    optionKeys: [...optionKeys],
  };
}

function buildHelperDispatchServiceIds(helperOfferings = [], catalogIndex = null) {
  const approved = collectDispatchKeysForOfferings(getApprovedActiveHelperServiceOfferings(helperOfferings), catalogIndex);
  const pending = collectDispatchKeysForOfferings(getPendingActiveHelperServiceOfferings(helperOfferings), catalogIndex);

  return {
    categoryIds: approved.categoryIds,
    serviceIds: approved.serviceIds,
    expandedServiceIds: approved.expandedServiceIds,
    approvedOptionKeys: approved.optionKeys,
    pendingCategoryIds: pending.categoryIds,
    pendingServiceIds: pending.serviceIds,
    pendingExpandedServiceIds: pending.expandedServiceIds,
    pendingOptionKeys: pending.optionKeys,
  };
}

function buildRequestedOptionQueryKeys(requestServiceIds = [], catalogIndex = null, requestOptionId = '') {
  const optionToken = normalizeDispatchToken(requestOptionId);
  const serviceTokens = [...new Set(
    (Array.isArray(requestServiceIds) ? requestServiceIds : [])
      .map((id) => normalizeDispatchToken(id))
      .filter(Boolean),
  )];
  const requestedEntries = resolveRequestedServiceEntries(serviceTokens, catalogIndex);
  const requiresOptionMatch = Boolean(optionToken)
    || requestedEntries.some((entry) => Array.isArray(entry?.options) && entry.options.length > 0);

  if (!requiresOptionMatch) {
    return { requiresOptionMatch: false, optionQueryKeys: [] };
  }
  if (!optionToken) {
    return { requiresOptionMatch: true, optionQueryKeys: [] };
  }

  const keys = new Set();
  serviceTokens.forEach((serviceToken) => {
    keys.add(`${serviceToken}::${optionToken}`);
    const entry = catalogIndex?.byId?.get(serviceToken) || null;
    if (entry?.optionApplicationMode === 'unified') {
      keys.add(`${serviceToken}::__unified__`);
    }
  });

  return {
    requiresOptionMatch: true,
    optionQueryKeys: [...keys],
  };
}

function helperServiceOfferingMatchesRequest(
  offering = {},
  categoryId = '',
  requestServiceIds = [],
  catalogIndex = null,
  requestOptionId = '',
  expandRequestedServiceTokensFn = null,
) {
  const categoryToken = normalizeDispatchToken(categoryId);
  if (!categoryToken) return false;

  const serviceToken = normalizeDispatchToken(offering.serviceId);
  const hasStrictCatalog = catalogIndex?.byId instanceof Map;
  const catalogEntry = hasStrictCatalog ? (catalogIndex.byId.get(serviceToken) || null) : null;
  if (hasStrictCatalog && (!catalogEntry || catalogEntry.active === false || catalogEntry.approved === false)) {
    return false;
  }
  const effectiveCategoryToken = normalizeDispatchToken(catalogEntry?.categoryId || offering.categoryId);
  if (effectiveCategoryToken !== categoryToken) return false;

  const offeringOptionToken = normalizeDispatchToken(offering.optionId || '');
  const requestOptionToken = normalizeDispatchToken(requestOptionId);

  const requestedTokens = typeof expandRequestedServiceTokensFn === 'function'
    ? expandRequestedServiceTokensFn(requestServiceIds, catalogIndex)
    : [...new Set((Array.isArray(requestServiceIds) ? requestServiceIds : []).map(normalizeDispatchToken).filter(Boolean))];

  const requestedEntries = resolveRequestedServiceEntries(requestServiceIds, catalogIndex);
  const requiresOptionMatch = Boolean(requestOptionToken)
    || requestedEntries.some((entry) => Array.isArray(entry?.options) && entry.options.length > 0);

  if (!requestedTokens.length && !requiresOptionMatch) return true;

  const offeringTokens = new Set([serviceToken].filter(Boolean));
  (Array.isArray(catalogEntry?.includedServiceIds) ? catalogEntry.includedServiceIds : []).forEach((includedId) => {
    const token = normalizeDispatchToken(includedId);
    if (token) offeringTokens.add(token);
  });

  const serviceMatches = !requestedTokens.length || requestedTokens.some((token) => offeringTokens.has(token));
  if (!serviceMatches) return false;

  if (!requiresOptionMatch) {
    return !offeringOptionToken;
  }

  if (!requestOptionToken) {
    return false;
  }

  if (offeringOptionToken) {
    return offeringOptionToken === requestOptionToken;
  }

  // No offering.optionId (service-level approval): only matches when the catalog service uses unified application mode
  return catalogEntry?.optionApplicationMode === 'unified';
}

function isHelperServiceOfferingDispatchable(offering = null) {
  if (!offering || typeof offering !== 'object') return false;
  if (offering.active === false) return false;
  const status = String(offering.status || '').trim().toLowerCase();
  const isApprovedVerified = offering.approved === true
    && offering.verified === true
    && status === 'approved';
  const isPendingUnverified = status === 'pending' && offering.approved !== true;
  return isApprovedVerified || isPendingUnverified;
}

function hasHelperServiceOfferingBecomeDispatchEnabled(before = null, after = null) {
  if (!after || typeof after !== 'object') return false;
  if (after.active === false) return false;
  if (!isHelperServiceOfferingDispatchable(after)) return false;

  const wasActive = Boolean(before && before.active !== false);
  const wasDispatchableBefore = isHelperServiceOfferingDispatchable(before);
  if (!wasActive || !wasDispatchableBefore) {
    return true;
  }

  const serviceChanged = normalizeDispatchToken(before?.serviceId || '') !== normalizeDispatchToken(after.serviceId || '')
    || normalizeDispatchToken(before?.optionId || '') !== normalizeDispatchToken(after.optionId || '');
  if (serviceChanged) {
    return true;
  }

  const wasApprovedVerified = Boolean(
    before
    && before.approved === true
    && before.verified === true
    && String(before.status || '').trim().toLowerCase() === 'approved',
  );
  const isApprovedVerifiedNow = Boolean(
    after.approved === true
    && after.verified === true
    && String(after.status || '').trim().toLowerCase() === 'approved',
  );
  return !wasApprovedVerified && isApprovedVerifiedNow;
}

module.exports = {
  normalizeDispatchToken,
  getHelperPayoutVerificationStatus,
  hasVerifiedHelperPayout,
  normalizeHelperServiceOfferingDocument,
  getApprovedActiveHelperServiceOfferings,
  getPendingActiveHelperServiceOfferings,
  hasCompletedHelperVerificationPrerequisites,
  collectDispatchKeysForOfferings,
  buildHelperDispatchServiceIds,
  buildRequestedOptionQueryKeys,
  helperServiceOfferingMatchesRequest,
  isHelperServiceOfferingDispatchable,
  hasHelperServiceOfferingBecomeDispatchEnabled,
};
