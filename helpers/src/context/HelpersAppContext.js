import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getServiceById } from '../constants/serviceCatalog';
import { useAuth } from './AuthContext';
import { updateHelperProfile } from '../services/userService';
import { logError, logInfo } from '../services/logger';
import { deleteUploadedFile, uploadLocalFile } from '../services/storageService';
import { groupCompletedJobsByWeek, HELPER_PAYOUT_RATE, PLATFORM_FEE_RATE, shouldIncludeJobInPayouts } from '../utils/payouts';
import { acceptHelperAgreement as acceptHelperAgreementRequest } from '../services/legalAgreementService';
import { subscribeToHelperWeeklyPayouts } from '../services/helperPayoutService';
import { getHelperWalletSnapshot, resolveLegacyCompletedJobsWallet } from '../services/helperWalletService';
import { getMyPoliceClearanceReview } from '../services/policeClearanceService';
import {
  requestHelperLocationPermission,
  syncHelperCurrentLocation,
  watchAndSyncHelperLocation,
} from '../services/helperLocationService';
import { subscribeToServiceCatalog } from '../services/serviceCatalogService';
import {
  deleteHelperServiceOffering,
  submitHelperServiceOffering,
  subscribeToHelperServiceOfferings,
  updateHelperServiceOfferingActive,
} from '../services/helperServiceOfferingService';
import {
  getStoredActiveTrackingSession,
  isTrackableActiveJobStatus,
  stopActiveJobTracking,
} from '../services/activeJobTrackingService';
import {
  acceptServiceRequestOffer,
  declineServiceRequestOffer,
  mapServiceRequestToActiveJob,
  mapServiceRequestToHistoryItem,
  mapServiceRequestToOffer,
  subscribeToHelperActiveServiceRequest,
  subscribeToHelperAvailableServiceRequests,
  subscribeToHelperServiceRequests,
  updateHelperActiveRequestStatus,
  cancelServiceRequest,
  finalizeServiceRequestBilling,
} from '../services/serviceRequestService';

const HelpersAppContext = createContext(null);

const FALLBACK_PROFILE = {
  firstName: '',
  lastName: '',
  fullName: '',
  providerType: '',
  businessName: '',
  phoneNumber: '',
  homeAddress: '',
  city: 'Johannesburg',
  rating: 0,
  profilePhoto: '',
  profilePhotoObjectPath: '',
  onlineStatus: 'offline',
  locationSharingEnabled: false,
  liveLocation: null,
  verificationStatus: 'pending',
  agreement: {
    documentId: 'helper_agreement',
    title: 'Helper Agreement',
    legalEntityName: 'Uncedo, operated by Jabu Msiza',
    acceptedVersion: '',
    requiredVersion: '1.0.1',
    requiredVersionId: 'helper_agreement_1.0.1',
    currentVersion: '1.0.1',
    currentVersionId: 'helper_agreement_1.0.1',
    currentVersionAccepted: false,
    acceptedCurrentVersion: false,
    acceptedAt: null,
  },
  payout: {
    bankName: '',
    accountHolder: '',
    accountNumber: '',
    recipientCode: '',
    verificationStatus: 'pending',
  },
  services: [],
  metrics: {
    acceptanceRate: 0,
    completionRate: 0,
    overallRating: 0,
    avgResponseMinutes: 0,
    cancellationRate: 0,
    recentAssignmentsCount: 0,
  },
};

const INITIAL_WEEKLY_PAYOUTS = [];
const EMPTY_HELPER_WALLET = {
  wallet: { balanceMinor: 0, balance: 0, availableMinor: 0, reservedMinor: 0, outstandingCommissionMinor: 0, reconciliationBlocked: false, currency: 'ZAR' },
  nextPayoutEstimateMinor: 0,
  legacySummary: { unresolvedAmountMinor: 0, unresolvedAmount: 0, unresolvedJobsCount: 0, hasUnresolvedLegacyJobs: false },
  transactions: [],
};

function createPicture(uri) {
  const normalizedUri = typeof uri === 'string' ? uri : uri?.uri;
  return {
    id: `pic_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
    uri: String(normalizedUri || '').trim(),
    objectPath: typeof uri === 'object' ? String(uri?.objectPath || '').trim() : '',
    uploadedAt: typeof uri === 'object' ? (uri?.uploadedAt || new Date().toISOString()) : new Date().toISOString(),
  };
}

function slugify(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizePictureEntry(picture) {
  if (!picture) return null;
  if (typeof picture === 'string') {
    const normalizedUri = String(picture || '').trim();
    if (!normalizedUri) return null;
    return createPicture(normalizedUri);
  }

  const normalizedUri = String(picture.uri || picture.downloadUrl || '').trim();
  if (!normalizedUri) return null;

  return {
    id: String(picture.id || `pic_${slugify(normalizedUri).slice(0, 24)}`),
    uri: normalizedUri,
    objectPath: String(picture.objectPath || '').trim(),
    uploadedAt: picture.uploadedAt || new Date().toISOString(),
  };
}


function withServiceMetadata(profile) {
  return { ...profile, services: [] };
}

function normalizeProfile(user, existingProfile = null) {
  if (!user) return withServiceMetadata(FALLBACK_PROFILE, existingProfile);

  const { whatsappAuthenticated: _whatsappAuthenticated, ...userProfile } = user;
  const fullName = String(user.fullName || user.displayName || '').trim();
  const firstName = String(user.firstName || '').trim();
  const lastName = String(user.lastName || '').trim();

  return withServiceMetadata({
    ...FALLBACK_PROFILE,
    ...userProfile,
    fullName,
    firstName,
    lastName,
    payout: {
      ...FALLBACK_PROFILE.payout,
      ...(user.payout || {}),
    },
    agreement: {
      ...FALLBACK_PROFILE.agreement,
      ...(user.agreement || {}),
    },
    metrics: {
      ...FALLBACK_PROFILE.metrics,
      ...(user.metrics || {}),
    },
    services: [],
  }, existingProfile);
}

function formatRestrictionReasonLabel(reason = '') {
  const clean = String(reason || '').trim().toLowerCase();
  if (!clean) return 'Safety / moderation review';
  if (clean === 'admin_manual_suspension') return 'Manual administrator suspension';
  return clean.replaceAll('_', ' ');
}

export function resolveHelperAccountRestriction(profile = {}) {
  const adminStatus = String(profile?.adminStatus || '').trim().toLowerCase();
  const verificationStatus = String(profile?.verificationStatus || '').trim().toLowerCase();
  const accountStatus = String(profile?.accountStatus || '').trim().toLowerCase();

  const isSuspended = Boolean(
    profile?.suspended === true
      || profile?.isSuspended === true
      || adminStatus === 'suspended',
  );
  const isBlocked = Boolean(profile?.blocked === true || profile?.isBlocked === true);
  const isSafetyPaused = Boolean(
    !isSuspended
      && !isBlocked
      && (profile?.matchingFrozen === true
        || profile?.isMatchingFrozen === true
        || profile?.dispatchPaused === true
        || profile?.isDispatchPaused === true),
  );
  const isPendingDeletion = accountStatus === 'pending_deletion';
  const isRejected = !isSuspended && !isBlocked && verificationStatus === 'rejected';

  const caseReference = String(profile?.suspensionCaseId || profile?.freezeCaseId || '').trim();
  const rawReason = String(profile?.suspensionReason || profile?.freezeReason || '').trim();
  const notes = String(profile?.suspensionNotes || '').trim();
  const reasonLabel = formatRestrictionReasonLabel(rawReason);

  const restricted = isSuspended || isBlocked || isSafetyPaused || isPendingDeletion || isRejected;

  let badgeLabel = '';
  let headline = '';
  let detail = '';

  if (isSuspended || isBlocked) {
    badgeLabel = 'Account suspended';
    headline = 'Your helper account has been suspended';
    const parts = [`Your helper account is suspended (${reasonLabel}).`];
    if (caseReference) parts.push(`Case ref: ${caseReference}.`);
    if (notes) parts.push(`Admin note: ${notes}.`);
    parts.push('Going online and receiving job requests are disabled.');
    detail = parts.join(' ');
  } else if (isSafetyPaused) {
    badgeLabel = 'Safety review pause';
    headline = 'Your account is temporarily paused under safety review';
    const parts = [`Your account is under a temporary safety review pause (${reasonLabel}).`];
    if (caseReference) parts.push(`Case ref: ${caseReference}.`);
    parts.push('You cannot go online or accept jobs until Uncedo Trust & Safety completes the review.');
    detail = parts.join(' ');
  } else if (isPendingDeletion) {
    badgeLabel = 'Scheduled for deletion';
    headline = 'Account scheduled for deletion';
    detail = 'Your helper account is scheduled for deletion. Reactivate your account before going online.';
  } else if (isRejected) {
    badgeLabel = 'Account flagged for review';
    headline = 'Your helper account is currently blocked from dispatch';
    detail = 'Your helper profile is marked under review or rejected by Uncedo admin.';
  }

  return {
    restricted,
    isSuspended,
    isBlocked,
    isSafetyPaused,
    isPendingDeletion,
    isRejected,
    caseReference,
    rawReason,
    reasonLabel,
    notes,
    badgeLabel,
    headline,
    detail,
  };
}

function getHelperOnboardingStatus(profile, { serviceCatalog = [], serviceCatalogResolved = false, helperServiceOfferings = [], whatsappAuthenticated = false } = {}) {
  const firstName = String(profile?.firstName || '').trim();
  const lastName = String(profile?.lastName || '').trim();
  const fullName = String(profile?.fullName || '').trim();
  const providerType = String(profile?.providerType || '').trim().toLowerCase();
  const businessName = String(profile?.businessName || '').trim();
  const hasAgreement = profile?.agreement?.acceptedVersion
    && profile?.agreement?.acceptedVersion === profile?.agreement?.requiredVersion
    && (
      profile?.agreement?.currentVersionAccepted === true
      || profile?.agreement?.acceptedCurrentVersion === true
      || profile?.agreement?.acceptedVersion === profile?.agreement?.requiredVersion
    );
  const payout = profile?.payout || {};
  const hasPayout = Boolean(
    payout.bankName
    && payout.accountHolder
    && payout.accountNumber
    && payout.recipientCode
    && payout.verificationStatus === 'verified'
  );
  const isVerified = profile?.verificationStatus === 'verified';
  const hasAnyService = helperServiceOfferings.length > 0;
  const catalogById = new Map(
    (Array.isArray(serviceCatalog) ? serviceCatalog : [])
      .filter((entry) => entry.active !== false)
      .map((entry) => [String(entry.id || '').trim().toLowerCase(), entry])
      .filter(([key]) => Boolean(key)),
  );
  const hasQualifiedServiceOfferings = helperServiceOfferings.some((offering) => {
    const svcKey = String(offering.serviceId || '').trim().toLowerCase();
    const catalogEntry = catalogById.get(svcKey) || null;
    if (serviceCatalogResolved && !catalogEntry) return false;
    const requiresPerOption = Array.isArray(catalogEntry?.options) && catalogEntry.options.length > 0 && catalogEntry.optionApplicationMode !== 'unified';
    const hasOptionOrUnified = !requiresPerOption || Boolean(String(offering.optionId || '').trim());
    return offering.status === 'approved'
      && offering.active !== false
      && offering.approved === true
      && offering.verified === true
      && hasOptionOrUnified
      && Array.isArray(offering.photos)
      && offering.photos.length > 0;
  });
  const hasVerificationServiceOfferings = helperServiceOfferings.some((offering) => {
    const svcKey = String(offering.serviceId || '').trim().toLowerCase();
    const catalogEntry = catalogById.get(svcKey) || null;
    if (serviceCatalogResolved && !catalogEntry) return false;
    const requiresPerOption = Array.isArray(catalogEntry?.options) && catalogEntry.options.length > 0 && catalogEntry.optionApplicationMode !== 'unified';
    const hasOptionOrUnified = !requiresPerOption || Boolean(String(offering.optionId || '').trim());
    const inherited = catalogEntry?.type === 'bundle' && catalogEntry?.inheritBundleImages !== false;
    return ['approved', 'pending'].includes(String(offering.status || '').toLowerCase())
      && offering.active !== false
      && hasOptionOrUnified
      && (inherited || (Array.isArray(offering.photos) && offering.photos.length > 0));
  });
  const hasProfilePhoto = Boolean(String(profile?.profilePhoto || profile?.selfieUrl || '').trim());
  const hasName = Boolean(fullName || (firstName && lastName));
  const hasProviderType = providerType === 'individual' || providerType === 'business';
  const hasBusinessName = providerType !== 'business' || Boolean(businessName);
  const hasWhatsAppNumber = Boolean(String(profile?.phoneNumber || '').trim() || whatsappAuthenticated);
  const clearanceStatusLower = String(profile?.policeClearanceStatus || '').trim().toLowerCase();
  const clearanceApproved = profile?.policeClearanceRequired !== true || clearanceStatusLower === 'approved';
  const restriction = resolveHelperAccountRestriction(profile);
  const accountBlockedOrSuspended = restriction.restricted;
  const verificationDispatchReady = Boolean(
    hasName
      && hasProviderType
      && hasBusinessName
      && hasWhatsAppNumber
      && hasProfilePhoto
      && hasAnyService
      && serviceCatalogResolved
      && hasVerificationServiceOfferings
      && hasAgreement
      && clearanceApproved
      && hasPayout
      && !accountBlockedOrSuspended,
  );

  if (restriction.restricted) {
    return {
      complete: false,
      verificationDispatchReady: false,
      restricted: true,
      restriction,
      step: 'verification',
      message: restriction.detail,
    };
  }

  if (!hasName) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'profile', message: 'Add the helper name before going online.' };
  }

  if (!hasProviderType) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'profile', message: 'Choose whether the helper profile is an individual or a business.' };
  }

  if (!hasBusinessName) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'profile', message: 'Add the business name before going online.' };
  }

  if (!hasWhatsAppNumber) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'profile', message: 'Add a WhatsApp number to complete your helper profile.' };
  }

  if (!hasProfilePhoto) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'profile', message: 'Capture a helper profile selfie before going online.' };
  }

  if (!hasAnyService) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'services', message: 'Add at least one helper offering before going online.' };
  }

  if (!serviceCatalogResolved) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'services', message: 'Loading the live service catalog...' };
  }

  if (!hasQualifiedServiceOfferings) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'services', message: 'Add at least one approved offering with a portfolio or an approved inherited bundle before going online.' };
  }

  if (!hasAgreement) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'agreement', message: 'Accept the latest Helper Agreement before going online.' };
  }

  if (!clearanceApproved) {
    return {
      complete: false,
      verificationDispatchReady,
      restricted: false,
      restriction,
      step: 'verification',
      message: clearanceStatusLower === 'pending' || clearanceStatusLower === 'uploading'
        ? 'Your police-clearance document is waiting for Uncedo review.'
        : 'Send your police-clearance document in your linked WhatsApp chat and wait for Uncedo review.',
    };
  }

  if (!hasPayout) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'payout', message: 'Add verified payout details so Uncedo can pay your helper share.' };
  }

  if (!isVerified) {
    return { complete: false, verificationDispatchReady, restricted: false, restriction, step: 'verification', message: 'Your account must be verified before you can accept helper jobs.' };
  }

  return {
    complete: true,
    verificationDispatchReady: true,
    restricted: false,
    restriction,
    step: null,
    message: 'Helper profile complete. You can go online, accept jobs, and receive payouts.',
  };
}

export function HelpersAppProvider({ children }) {
  const { user } = useAuth();
  const [profile, setProfile] = useState(() => normalizeProfile(user));
  const [jobOffers, setJobOffers] = useState([]);
  const [activeJob, setActiveJob] = useState(null);
  const [activeJobResolved, setActiveJobResolved] = useState(false);
  const [serviceRequests, setServiceRequests] = useState([]);
  const [weeklyPayouts, setWeeklyPayouts] = useState(INITIAL_WEEKLY_PAYOUTS);
  const [helperWalletSnapshot, setHelperWalletSnapshot] = useState(EMPTY_HELPER_WALLET);
  const [helperWalletLoading, setHelperWalletLoading] = useState(false);
  const [helperWalletError, setHelperWalletError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [offerResponseState, setOfferResponseState] = useState({ offerId: '', action: '' });
  const [homeLocation, setHomeLocation] = useState(null);
  const [serviceCatalog, setServiceCatalog] = useState([]);
  const [serviceCatalogResolved, setServiceCatalogResolved] = useState(false);
  const [helperServiceOfferingsState, setHelperServiceOfferingsState] = useState([]);
  const helperLocationWatchRef = useRef(null);
  const activeJobCleanupPromiseRef = useRef(null);

  const refreshHelperWallet = useCallback(async () => {
    if (!user?.uid) {
      setHelperWalletSnapshot(EMPTY_HELPER_WALLET);
      setHelperWalletError('');
      return;
    }
    setHelperWalletLoading(true);
    try {
      const snapshot = await getHelperWalletSnapshot();
      setHelperWalletSnapshot(snapshot);
      setHelperWalletError('');
    } catch (error) {
      logError('HelpersAppContext.helperWallet', error);
      setHelperWalletError(error?.message || 'Unable to load wallet details.');
    } finally {
      setHelperWalletLoading(false);
    }
  }, [user?.uid]);

  const resolveLegacyWallet = useCallback(async () => {
    const result = await resolveLegacyCompletedJobsWallet();
    await refreshHelperWallet();
    return result;
  }, [refreshHelperWallet]);

  useEffect(() => {
    refreshHelperWallet();
  }, [refreshHelperWallet]);

  useEffect(() => {
    if (!user?.uid) {
      setHelperServiceOfferingsState([]);
      return undefined;
    }
    return subscribeToHelperServiceOfferings(
      user.uid,
      setHelperServiceOfferingsState,
      (error) => logError('HelpersAppContext.subscribeToHelperServiceOfferings', error),
    );
  }, [user?.uid]);

  useEffect(() => {
    setProfile((current) => normalizeProfile(user, current));
  }, [user]);;

  useEffect(() => {
    let active = true;
    if (!user?.uid) return () => { active = false; };
    getMyPoliceClearanceReview().then((result) => {
      if (!active) return;
      setProfile((current) => ({
        ...current,
        policeClearanceRequired: result.required === true,
        policeClearanceStatus: String(result.status || current.policeClearanceStatus || 'missing'),
      }));
    }).catch((error) => logError('HelpersAppContext.policeClearanceReadiness', error));
    return () => { active = false; };
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) {
      setJobOffers([]);
      setOfferResponseState({ offerId: '', action: '' });
      return () => {};
    }

    return subscribeToHelperAvailableServiceRequests(
      user.uid,
      (items) => {
        const mappedOffers = items.map(mapServiceRequestToOffer).filter(Boolean);
        logInfo('HelpersAppContext.jobOffers', 'Received helper job offers update.', {
          helperId: user.uid,
          rawCount: items.length,
          mappedCount: mappedOffers.length,
          requestIds: mappedOffers.map((offer) => offer.id),
          statuses: mappedOffers.map((offer) => offer.status),
        });
        setJobOffers(mappedOffers);
      },
      (error) => {
        logError('HelpersAppContext.jobOffers', error);
      },
    );
  }, [user?.uid]);

  useEffect(() => {
    if (!offerResponseState.offerId) {
      return;
    }

    const stillPresent = jobOffers.some((item) => item.id === offerResponseState.offerId);
    if (!stillPresent) {
      setOfferResponseState({ offerId: '', action: '' });
    }
  }, [jobOffers, offerResponseState.offerId]);

  useEffect(() => {
    if (!user?.uid) {
      setHomeLocation(null);
    }
  }, [user?.uid]);

  useEffect(() => {
    const unsubscribe = subscribeToServiceCatalog(
      (items) => {
        setServiceCatalog(items);
        setServiceCatalogResolved(true);
      },
      (error) => {
        logError('HelpersAppContext.serviceCatalog', error);
        setServiceCatalog([]);
        setServiceCatalogResolved(true);
      },
    );

    return () => {
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!user?.uid) {
      setActiveJob(null);
      setActiveJobResolved(false);
      return () => {};
    }

    setActiveJobResolved(false);

    return subscribeToHelperActiveServiceRequest(
      user.uid,
      (item) => {
        setActiveJob(item ? mapServiceRequestToActiveJob(item) : null);
        setActiveJobResolved(true);
      },
      (error) => {
        setActiveJobResolved(true);
        logError('HelpersAppContext.activeJob', error);
      },
    );
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) {
      setServiceRequests([]);
      return () => {};
    }

    return subscribeToHelperServiceRequests(
      user.uid,
      (items) => {
        setServiceRequests(items.map(mapServiceRequestToHistoryItem).filter(Boolean));
      },
      (error) => {
        logError('HelpersAppContext.serviceRequests', error);
      },
    );
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) {
      setWeeklyPayouts([]);
      return () => {};
    }

    return subscribeToHelperWeeklyPayouts(
      user.uid,
      (items) => {
        setWeeklyPayouts(items);
      },
      (error) => {
        logError('HelpersAppContext.weeklyPayouts', error);
      },
    );
  }, [user?.uid]);

  useEffect(() => {
    let active = true;

    const stopWatchingLocation = () => {
      helperLocationWatchRef.current?.remove?.();
      helperLocationWatchRef.current = null;
    };

    if (!user?.uid || profile.onlineStatus !== 'online' || profileRestrictionRestricted) {
      stopWatchingLocation();
      return () => {
        active = false;
      };
    }

    const startLocationSharing = async () => {
      try {
        const granted = await requestHelperLocationPermission();
        if (!active) return;

        if (!granted) {
          setSaveError('Location permission is required to show this helper on the nearby customer map.');
          return;
        }

        setSaveError('');
        const initialLocation = await syncHelperCurrentLocation();
        if (!active) return;
        setHomeLocation(initialLocation);

        helperLocationWatchRef.current = await watchAndSyncHelperLocation((nextLocation) => {
          if (!active) {
            return;
          }
          setHomeLocation(nextLocation);
        });
      } catch (error) {
        logError('HelpersAppContext.locationSharing', error);
        if (active) {
          setSaveError(error.message || 'Unable to share helper location right now.');
        }
      }
    };

    startLocationSharing();

    return () => {
      active = false;
      stopWatchingLocation();
    };
  }, [profile.onlineStatus, profileRestrictionRestricted, user?.uid]);

  useEffect(() => {
    let cancelled = false;

    const stopStaleTrackingSession = async () => {
      if (user?.uid && !activeJobResolved) {
        return;
      }

      const session = await getStoredActiveTrackingSession();
      if (cancelled || !session?.requestId) {
        return;
      }

      const activeRequestId = String(activeJob?.requestId || '').trim();
      const hasTrackableActiveJob = Boolean(
        user?.uid
        && activeRequestId
        && activeJob?.location
        && isTrackableActiveJobStatus(activeJob?.status),
      );

      if (hasTrackableActiveJob && session.requestId === activeRequestId) {
        return;
      }

      await finalizeActiveJobCleanup(activeJob?.status || (!user?.uid ? 'signed_out' : 'inactive'))
        .catch((error) => logError('HelpersAppContext.stopStaleTrackingSession', error));
    };

    stopStaleTrackingSession();

    return () => {
      cancelled = true;
    };
  }, [activeJob?.location, activeJob?.requestId, activeJob?.status, activeJobResolved, profile.onlineStatus, user?.uid]);

  const persistProfileUpdate = async (updates, traceLabel = 'helpers:context:persistProfileUpdate') => {
    if (!user?.uid) {
      throw new Error('A helper session is required.');
    }

    setSaving(true);
    setSaveError('');

    try {
      await updateHelperProfile(user.uid, updates, traceLabel);
      return { success: true };
    } catch (error) {
      logError('HelpersAppContext.persistProfileUpdate', error);
      setSaveError(error.message || 'Unable to save helper profile changes.');
      return { success: false, message: error.message || 'Unable to save helper profile changes.' };
    } finally {
      setSaving(false);
    }
  };

  const finalizeActiveJobCleanup = async (finalStatus) => {
    if (activeJobCleanupPromiseRef.current) {
      return activeJobCleanupPromiseRef.current;
    }

    const cleanupPromise = stopActiveJobTracking({
      finalStatus,
      keepLocationSharingEnabled: profile.onlineStatus === 'online',
    }).catch((error) => {
      logError('HelpersAppContext.finalizeActiveJobCleanup', error);
      throw error;
    }).finally(() => {
      activeJobCleanupPromiseRef.current = null;
    });

    activeJobCleanupPromiseRef.current = cleanupPromise;
    return cleanupPromise;
  };

  const applyProfileUpdate = async (updater, traceLabel = 'helpers:context:applyProfileUpdate') => {
    const nextProfile = withServiceMetadata(updater(profile));
    setProfile(nextProfile);
    const result = await persistProfileUpdate(nextProfile, traceLabel);
    if (!result.success) {
      setProfile((current) => normalizeProfile(user, current));
    }
    return result;
  };

  const onboardingStatus = useMemo(
    () => getHelperOnboardingStatus(profile, { serviceCatalog, serviceCatalogResolved, helperServiceOfferings: helperServiceOfferingsState, whatsappAuthenticated: user?.whatsappAuthenticated === true }),
    [profile, serviceCatalog, serviceCatalogResolved, helperServiceOfferingsState, user?.whatsappAuthenticated],
  );
  const helperRestriction = onboardingStatus.restriction || resolveHelperAccountRestriction(profile);
  const profileRestrictionRestricted = Boolean(helperRestriction.restricted);
  const helperServiceOfferings = helperServiceOfferingsState;

  useEffect(() => {
    if (!user?.uid || profile.onlineStatus !== 'online' || !profileRestrictionRestricted) {
      return;
    }
    helperLocationWatchRef.current?.remove?.();
    helperLocationWatchRef.current = null;
    setProfile((current) => withServiceMetadata({
      ...current,
      onlineStatus: 'offline',
      locationSharingEnabled: false,
    }));
    setSaveError(helperRestriction.detail);
    updateHelperProfile(user.uid, {
      onlineStatus: 'offline',
      locationSharingEnabled: false,
    }, 'helpers:context:enforceRestrictionOffline').catch((error) => {
      logError('HelpersAppContext.enforceRestrictionOffline', error);
    });
  }, [helperRestriction.detail, profile.onlineStatus, profileRestrictionRestricted, user?.uid]);

  const completedJobs = useMemo(
    () => serviceRequests.filter((item) => Number(item.raw?.helperWalletAccountingVersion || item.helperWalletAccountingVersion || 0) !== 1 && shouldIncludeJobInPayouts(item)),
    [serviceRequests],
  );

  const weeklyGroups = useMemo(
    () => groupCompletedJobsByWeek(completedJobs, weeklyPayouts),
    [completedJobs, weeklyPayouts],
  );

  const paymentSummary = useMemo(() => {
    const lifetimeHelperEarnings = weeklyGroups.reduce((sum, item) => sum + Number(item.helperAmount || 0), 0);
    const paidAmount = weeklyGroups
      .filter((item) => item.status === 'paid')
      .reduce((sum, item) => sum + Number(item.helperAmount || 0), 0);
    const unpaidAmount = weeklyGroups
      .filter((item) => item.status !== 'paid')
      .reduce((sum, item) => sum + Number(item.helperAmount || 0), 0);

    return {
      lifetimeHelperEarnings,
      paidAmount,
      unpaidAmount,
      currentWeekAmount: Number(weeklyGroups[0]?.helperAmount || 0),
    };
  }, [weeklyGroups]);

  const toggleOnlineStatus = async () => {
    if (helperRestriction.restricted) {
      if (profile.onlineStatus === 'online') {
        return applyProfileUpdate((current) => ({
          ...current,
          onlineStatus: 'offline',
          locationSharingEnabled: false,
        }), 'helpers:context:toggleOnlineStatus:restrictedOffline');
      }
      setSaveError(helperRestriction.detail);
      return { success: false, message: helperRestriction.detail };
    }

    if (!onboardingStatus.complete && !onboardingStatus.verificationDispatchReady) {
      return { success: false, message: onboardingStatus.message };
    }

    return applyProfileUpdate((current) => ({
      ...current,
      onlineStatus: current.onlineStatus === 'online' ? 'offline' : 'online',
      locationSharingEnabled: current.onlineStatus === 'online' ? false : current.locationSharingEnabled,
    }), 'helpers:context:toggleOnlineStatus');
  };

  const acceptOffer = async (offerId) => {
    const offer = jobOffers.find((item) => item.id === offerId);
    if (!offer || !user?.uid) return;
    if (helperRestriction.restricted) {
      setSaveError(helperRestriction.detail);
      return;
    }

    setSaveError('');
    setOfferResponseState({ offerId, action: 'accept' });
    try {
      await acceptServiceRequestOffer({
        requestId: offer.requestId || offer.id,
        helperId: user.uid,
        offerToken: offer.offerToken,
        offerRevision: offer.offerRevision,
      });
    } catch (error) {
      logError('HelpersAppContext.acceptOffer', error);
      setSaveError(error.message || 'Unable to accept this helper offer right now.');
      setOfferResponseState({ offerId: '', action: '' });
    }
  };

  const declineOffer = async (offerId) => {
    const offer = jobOffers.find((item) => item.id === offerId);
    if (!offer || !user?.uid) return;

    setSaveError('');
    setOfferResponseState({ offerId, action: 'decline' });
    try {
      await declineServiceRequestOffer({
        requestId: offer.requestId || offer.id,
        helperId: user.uid,
        offerToken: offer.offerToken,
        offerRevision: offer.offerRevision,
      });
    } catch (error) {
      logError('HelpersAppContext.declineOffer', error);
      setSaveError(error.message || 'Unable to decline this helper offer right now.');
      setOfferResponseState({ offerId: '', action: '' });
    }
  };

  const updateActiveJobStatus = async (status) => {
    if (!activeJob?.requestId || !user?.uid) return false;

    const nextStatus = status === 'in_progress' ? 'en_route' : status;
    setSaveError('');
    try {
      await updateHelperActiveRequestStatus({
        requestId: activeJob.requestId,
        helperId: user.uid,
        status: nextStatus,
      });
      if (['completed', 'canceled', 'rejected', 'inactive'].includes(String(nextStatus || '').toLowerCase())) {
        await finalizeActiveJobCleanup(nextStatus);
      }
      return true;
    } catch (error) {
      logError('HelpersAppContext.updateActiveJobStatus', error);
      setSaveError(error.message || 'Unable to update this helper job.');
      return false;
    }
  };

  const completeActiveJob = async () => {
    if (!activeJob) return false;

    setSaveError('');
    try {
      if (activeJob.requestId && user?.uid) {
        await updateHelperActiveRequestStatus({
          requestId: activeJob.requestId,
          helperId: user.uid,
          status: 'completed',
        });
      }
    } catch (error) {
      logError('HelpersAppContext.completeActiveJob', error);
      setSaveError(error.message || 'Unable to complete this helper job.');
      return false;
    }

    await finalizeActiveJobCleanup('completed').catch((error) => logError('HelpersAppContext.completeActiveJob.stopTracking', error));

    return true;
  };

  const cancelActiveJob = async (reason) => {
    if (!activeJob?.requestId || !user?.uid) return false;
    setSaving(true);
    setSaveError('');
    try {
      await cancelServiceRequest({
        requestId: activeJob.requestId,
        helperId: user.uid,
        reason,
      });
      await finalizeActiveJobCleanup('canceled');
      return true;
    } catch (error) {
      logError('HelpersAppContext.cancelActiveJob', error);
      setSaveError(error.message || 'Unable to cancel this job.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const completeActiveJobWithBilling = async () => {
    if (!activeJob?.requestId) return false;
    setSaving(true);
    setSaveError('');
    try {
      const result = await finalizeServiceRequestBilling({
        requestId: activeJob.requestId,
      });
      await finalizeActiveJobCleanup('completed').catch((error) => logError('HelpersAppContext.completeActiveJobWithBilling.stopTracking', error));
      return result || true;
    } catch (error) {
      logError('HelpersAppContext.completeActiveJobWithBilling', error);
      setSaveError(error.message || 'Unable to finalize billing for this job.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addServiceOfferingPicture = async () => ({ success: false, message: 'Use the service submission flow to upload work photos.' });

  const saveProfilePhoto = async ({ imageAsset, source = 'camera' }) => {
    if (!user?.uid || !imageAsset?.uri) {
      return { success: false, message: 'A captured profile image is required.' };
    }

    setSaving(true);
    setSaveError('');

    try {
      const upload = await uploadLocalFile({
        userId: user.uid,
        fileUri: imageAsset.uri,
        fileName: imageAsset.fileName || 'helper-selfie.jpg',
        mimeType: imageAsset.mimeType || 'image/jpeg',
        pathPrefix: 'helper-profile-photos',
      });

      const nextProfile = withServiceMetadata({
        ...profile,
        profilePhoto: upload.downloadUrl,
        selfieUrl: upload.downloadUrl,
        profilePhotoObjectPath: upload.objectPath,
        selfieCapturedAt: upload.uploadedAt,
        selfieCaptureSource: source,
      });

      setProfile(nextProfile);
      const result = await persistProfileUpdate(nextProfile, 'helpers:context:saveProfilePhoto');
      if (!result.success) {
        setProfile((current) => normalizeProfile(user, current));
        return result;
      }

      return { success: true, message: 'Profile selfie saved.' };
    } catch (error) {
      logError('HelpersAppContext.saveProfilePhoto', error);
      setSaveError(error.message || 'Unable to upload the profile selfie right now.');
      return { success: false, message: error.message || 'Unable to upload the profile selfie right now.' };
    } finally {
      setSaving(false);
    }
  };

  const addServiceOfferingWithPhoto = async ({
    serviceId,
    serviceName,
    categoryId,
    optionId = '',
    optionTitle = '',
    offeringId = '',
    imageAsset,
    imageAssets,
  }) => {
    const assets = [
      ...(Array.isArray(imageAssets) ? imageAssets : []),
      ...(imageAsset ? [imageAsset] : []),
    ].filter((asset) => asset?.uri).slice(0, 10);

    setSaving(true);
    setSaveError('');

    try {
      const normalizedServiceId = String(serviceId || '').trim().toLowerCase();
      const normalizedOptionId = String(optionId || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const catalogEntry = (Array.isArray(serviceCatalog) ? serviceCatalog : []).find((entry) => String(entry.id || '').trim().toLowerCase() === normalizedServiceId) || null;
      const existingOffering = (Array.isArray(helperServiceOfferings) ? helperServiceOfferings : []).find((entry) => (
        (offeringId && entry.offeringId === offeringId)
        || (String(entry.serviceId || '').trim().toLowerCase() === normalizedServiceId
          && String(entry.optionId || '').trim().toLowerCase() === normalizedOptionId)
      )) || null;
      const resolvedCategoryId = categoryId || catalogEntry?.categoryId || '';
      const allowsInheritedPortfolio = catalogEntry?.type === 'bundle' && catalogEntry?.inheritBundleImages !== false;
      const requiresOptionSelection = Array.isArray(catalogEntry?.options) && catalogEntry.options.length > 0 && catalogEntry.optionApplicationMode !== 'unified';
      if (requiresOptionSelection && !normalizedOptionId) {
        return { success: false, message: 'Select a specific option for this service before uploading proof photos.' };
      }
      if (!user?.uid || !serviceId || (!assets.length && !allowsInheritedPortfolio)) {
        return { success: false, message: 'A service and uploaded work photo are required unless this bundle inherits its portfolio.' };
      }
      const matchedCatalogOption = normalizedOptionId
        ? (Array.isArray(catalogEntry?.options) ? catalogEntry.options.find((opt) => String(opt.id || '').trim().toLowerCase() === normalizedOptionId) : null)
        : null;
      const resolvedOptionTitle = String(optionTitle || matchedCatalogOption?.title || existingOffering?.optionTitle || '').trim();
      const photos = [];
      for (const asset of assets) {
        const upload = await uploadLocalFile({
          userId: user.uid,
          fileUri: asset.uri,
          fileName: asset.fileName || `${slugify(resolvedOptionTitle || serviceName || serviceId)}.jpg`,
          mimeType: asset.mimeType || 'image/jpeg',
          pathPrefix: normalizedOptionId ? `helper-services/${serviceId}/${normalizedOptionId}` : `helper-services/${serviceId}`,
        });
        photos.push(createPicture({ uri: upload.downloadUrl, objectPath: upload.objectPath, uploadedAt: upload.uploadedAt }));
      }
      await submitHelperServiceOffering({
        helperId: user.uid,
        serviceId,
        categoryId: resolvedCategoryId,
        serviceName: serviceName || catalogEntry?.label || catalogEntry?.name || serviceId,
        optionId: normalizedOptionId,
        optionTitle: resolvedOptionTitle,
        offeringId: offeringId || existingOffering?.offeringId || '',
        photos: [...(existingOffering?.photos || []), ...photos].slice(0, 10),
      });
      const label = resolvedOptionTitle
        ? `${serviceName || catalogEntry?.label || serviceId} — ${resolvedOptionTitle}`
        : `${serviceName || catalogEntry?.label || serviceId}`;
      return { success: true, message: `${label} submitted for approval.` };
    } catch (error) {
      logError('HelpersAppContext.addServiceOfferingWithPhoto', error);
      setSaveError(error.message || 'Unable to upload this service photo right now.');
      return { success: false, message: error.message || 'Unable to upload this service photo right now.' };
    } finally {
      setSaving(false);
    }
  };

  const toggleServiceOfferingActive = async ({ serviceId, optionId = '', offeringId = '', active }) => {
    if (!user?.uid || (!serviceId && !offeringId)) return { success: false, message: 'Service reference is required.' };
    await updateHelperServiceOfferingActive({ helperId: user.uid, serviceId, optionId, offeringId, active });
    return { success: true };
  };

  const removeServiceOffering = async ({ serviceId, optionId = '', offeringId = '' }) => {
    if (!user?.uid || (!serviceId && !offeringId)) return { success: false, message: 'Service reference is required.' };
    const normalizedOptionId = String(optionId || '').trim().toLowerCase();
    const offering = helperServiceOfferingsState.find((item) => (
      (offeringId && item.offeringId === offeringId)
      || (item.serviceId === serviceId && String(item.optionId || '').trim().toLowerCase() === normalizedOptionId)
    ));
    await Promise.all((offering?.photos || []).map((photo) => photo?.objectPath).filter(Boolean).map((objectPath) => deleteUploadedFile(objectPath).catch((error) => {
      logError('HelpersAppContext.removeServiceOffering.deleteUploadedFile', error);
    })));
    await deleteHelperServiceOffering({ helperId: user.uid, serviceId, optionId, offeringId: offeringId || offering?.offeringId || '' });
    return { success: true };
  };

  const removeServiceOfferingPicture = async () => ({ success: false, message: 'Photo removal is managed by resubmitting the service in this development build.' });


  const acceptAgreement = async ({ typedSignatureName, checkboxAccepted = true } = {}) => {
    if (!user?.uid) {
      return { success: false, message: 'A helper session is required.' };
    }

    setSaving(true);
    setSaveError('');

    try {
      const result = await acceptHelperAgreementRequest({
        typedSignatureName,
        checkboxAccepted,
      });

      if (result?.agreement) {
        setProfile((current) => withServiceMetadata({
          ...current,
          agreement: {
            ...(current?.agreement || {}),
            ...result.agreement,
          },
        }));
      }

      return { success: true, ...result };
    } catch (error) {
      logError('HelpersAppContext.acceptAgreement', error);
      setSaveError(error.message || 'Unable to accept the Helper Agreement right now.');
      return { success: false, message: error.message || 'Unable to accept the Helper Agreement right now.' };
    } finally {
      setSaving(false);
    }
  };

  const updateProfileBasics = async (updates = {}) => {
    return applyProfileUpdate((current) => {
      const next = {
        ...current,
        ...updates,
      };
      const nextFirstName = String(next.firstName || '').trim();
      const nextLastName = String(next.lastName || '').trim();
      next.fullName = String(
        next.fullName
        || [nextFirstName, nextLastName].filter(Boolean).join(' ')
      ).trim();
      if (String(next.providerType || '').trim().toLowerCase() !== 'business') {
        next.businessName = '';
      }
      return next;
    }, 'helpers:context:updateProfileBasics');
  };

  const updatePayoutDetails = async (updates = {}) => {
    return applyProfileUpdate((current) => ({
      ...current,
      payout: {
        ...current.payout,
        ...updates,
      },
    }), 'helpers:context:updatePayoutDetails');
  };

  const value = useMemo(() => ({
    profile,
    homeLocation,
    helperServiceOfferings,
    onboardingStatus,
    restriction: helperRestriction,
    jobOffers,
    offerResponseState,
    activeJob,
    serviceRequests,
    completedJobs,
    weeklyGroups,
    weeklyPayouts,
    paymentSummary,
    helperWalletSnapshot,
    helperWalletLoading,
    helperWalletError,
    refreshHelperWallet,
    saving,
    saveError,
    serviceCatalog,
    payoutRates: {
      platform: PLATFORM_FEE_RATE,
      helper: HELPER_PAYOUT_RATE,
    },
    setHomeLocation,
    actions: {
      toggleOnlineStatus,
      clearSaveError: () => setSaveError(''),
      acceptOffer,
      declineOffer,
      updateActiveJobStatus,
      completeActiveJob,
      cancelActiveJob,
      completeActiveJobWithBilling,
      saveProfilePhoto,
      addServiceOfferingPicture,
      addServiceOfferingWithPhoto,
      toggleServiceOfferingActive,
      removeServiceOffering,
      removeServiceOfferingPicture,
      acceptAgreement,
      updateProfileBasics,
      updatePayoutDetails,
      resolveLegacyWallet,
    },
  }), [
    activeJob,
    helperRestriction,
    helperServiceOfferings,
    homeLocation,
    jobOffers,
    offerResponseState,
    onboardingStatus,
    paymentSummary,
    helperWalletError,
    helperWalletLoading,
    helperWalletSnapshot,
    profile,
    refreshHelperWallet,
    saveError,
    saving,
    serviceCatalog,
    serviceRequests,
    weeklyGroups,
    weeklyPayouts,
    setHomeLocation,
  ]);

  return (
    <HelpersAppContext.Provider value={value}>
      {children}
    </HelpersAppContext.Provider>
  );
}

export function useHelpersApp() {
  const context = useContext(HelpersAppContext);
  if (!context) {
    throw new Error('useHelpersApp must be used within HelpersAppProvider.');
  }
  return context;
}
