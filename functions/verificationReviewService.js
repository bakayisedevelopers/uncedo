'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeServiceCatalogEntry, resolveSelectedServiceOption } = require('./serviceMarketplacePricing');
const { normalizeDispatchToken } = require('./helperDispatchEligibility');
const { formatWhatsAppText } = require('./whatsapp/messageFormatting');
const { downloadMetaMedia } = require('./whatsapp/mediaProcessor');

const VERIFICATION_REVIEW_TTL_MS = 48 * 60 * 60 * 1000;

function mergeOfferingPhotos(existingPhotos = [], addedPhotos = [], maxPhotos = 15) {
  const merged = [];
  const seen = new Set();
  for (const photo of [...(Array.isArray(existingPhotos) ? existingPhotos : []), ...(Array.isArray(addedPhotos) ? addedPhotos : [])]) {
    if (!photo) continue;
    const uri = typeof photo === 'string' ? photo.trim() : String(photo.uri || photo.url || '').trim();
    const key = uri || String(photo.id || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(photo);
  }
  return merged.slice(0, maxPhotos);
}

function buildCanonicalOfferingDocId(helperId = '', serviceId = '', optionId = '') {
  const cleanHelperId = String(helperId || '').trim();
  const serviceSlug = normalizeDispatchToken(serviceId);
  const optionSlug = normalizeDispatchToken(optionId);
  if (!cleanHelperId || !serviceSlug) return '';
  return optionSlug ? `${cleanHelperId}_${serviceSlug}__${optionSlug}` : `${cleanHelperId}_${serviceSlug}`;
}

function buildVerificationRatingPrompt({ requestId = '', serviceTitle = 'your service', helperName = 'your helper' } = {}) {
  const cleanRequestId = String(requestId || '').trim();
  const safeService = String(serviceTitle || 'your service').trim().slice(0, 100);
  const safeHelper = String(helperName || 'your helper').trim().slice(0, 80);
  const body = formatWhatsAppText(
    `🌟 *Verify ${safeHelper}'s work*\n\nYour free verification job for *${safeService}* is complete! Your feedback helps verify *${safeHelper}* on Uncedo.\n\n*Step 1 of 3:* How would you rate their work from *1 to 5 stars*?`,
  ).slice(0, 1000);

  return {
    text: body,
    interactive: {
      type: 'list',
      body: { text: body },
      action: {
        button: 'Rate 1-5 stars',
        sections: [
          {
            title: `Rate ${safeHelper}`.slice(0, 24),
            rows: [
              { id: `wa_vrev_rate_${cleanRequestId}_5`, title: '5 Stars - Excellent', description: 'Outstanding work & service' },
              { id: `wa_vrev_rate_${cleanRequestId}_4`, title: '4 Stars - Good', description: 'Great experience' },
              { id: `wa_vrev_rate_${cleanRequestId}_3`, title: '3 Stars - Okay', description: 'Satisfactory service' },
              { id: `wa_vrev_rate_${cleanRequestId}_2`, title: '2 Stars - Fair', description: 'Needs improvement' },
              { id: `wa_vrev_rate_${cleanRequestId}_1`, title: '1 Star - Poor', description: 'Unsatisfactory work' },
            ],
          },
        ],
      },
    },
  };
}

function buildVerificationPhotoPrompt({ requestId = '', serviceTitle = 'the service', helperName = 'your helper', photoCount = 0 } = {}) {
  const cleanRequestId = String(requestId || '').trim();
  const safeService = String(serviceTitle || 'the service').trim().slice(0, 100);
  const safeHelper = String(helperName || 'your helper').trim().slice(0, 80);
  const count = Math.max(0, Number(photoCount || 0) || 0);

  if (count === 0) {
    const text = formatWhatsAppText(
      `📸 *Step 2 of 3: Work photos required*\n\nPlease send *1 or more photos* of the completed *${safeService}* work done by *${safeHelper}*.\n\nOnce you’ve sent at least one photo, you can add any final comments.`,
    );
    return { text, interactive: null };
  }

  const body = formatWhatsAppText(
    `📸 *Work photo #${count} saved!*\n\nYou can send another photo of the completed work, or tap *Done adding photos* to move to Step 3 (comments).`,
  ).slice(0, 1024);

  return {
    text: body,
    interactive: {
      type: 'button',
      body: { text: body },
      action: {
        buttons: [
          { type: 'reply', reply: { id: `wa_vrev_photos_done_${cleanRequestId}`.slice(0, 250), title: 'Done adding photos' } },
        ],
      },
    },
  };
}

function buildVerificationCommentPrompt({ requestId = '', rating = 5, photoCount = 1 } = {}) {
  const cleanRequestId = String(requestId || '').trim();
  const body = formatWhatsAppText(
    `💬 *Step 3 of 3: Comments*\n\nThanks! We saved your *${rating}/5 star* rating and *${photoCount}* work ${photoCount === 1 ? 'photo' : 'photos'}.\n\nPlease type any brief comments about the work or service, or tap *Skip comment* to finish.`,
  ).slice(0, 1024);

  return {
    text: body,
    interactive: {
      type: 'button',
      body: { text: body },
      action: {
        buttons: [
          { type: 'reply', reply: { id: `wa_vrev_skip_comment_${cleanRequestId}`.slice(0, 250), title: 'Skip comment' } },
        ],
      },
    },
  };
}

function parseVerificationReviewStarReply({ buttonId = '', text = '' } = {}) {
  const matchButton = String(buttonId || '').trim().match(/^wa_vrev_rate_([A-Za-z0-9_-]+)_([1-5])$/i);
  if (matchButton) {
    return { requestId: matchButton[1], rating: Number(matchButton[2]) };
  }
  const matchText = String(text || '').trim().match(/^([1-5])(?:\s*(?:stars?|\/\s*5))?$/i);
  if (matchText) {
    return { requestId: '', rating: Number(matchText[1]) };
  }
  return null;
}

async function uploadVerificationReviewWorkPhoto({
  inbound = {},
  mediaSecrets = {},
  bucket,
  helperId = '',
  serviceId = '',
  optionId = '',
  requestId = '',
  identityId = '',
  customerId = '',
  downloadMediaFn = downloadMetaMedia,
} = {}) {
  const rawType = String(inbound?.type || '').trim().toLowerCase();
  const mime = String(inbound?.media?.mimeType || '').split(';')[0].trim().toLowerCase();
  if (rawType !== 'image' || !inbound?.media?.mediaId) {
    return { code: 'unsupported' };
  }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    return { code: 'unsupported' };
  }
  if (!mediaSecrets?.accessToken || !mediaSecrets?.graphApiVersion || !bucket) {
    return { code: 'not-configured' };
  }

  const media = await downloadMediaFn({
    mediaId: inbound.media.mediaId,
    mediaType: 'image',
    mimeType: mime,
    sha256: inbound.media.sha256,
    accessToken: mediaSecrets.accessToken,
    graphApiVersion: mediaSecrets.graphApiVersion,
  });

  const safeServiceSlug = normalizeDispatchToken(serviceId || 'service') || 'service';
  const safeOptSlug = normalizeDispatchToken(optionId || 'service') || 'service';
  const safeHelperId = String(helperId || 'helper').trim() || 'helper';
  const safeReqId = String(requestId || 'request').trim() || 'request';
  const now = Date.now();
  const objectPath = `helper-services/${safeServiceSlug}/${safeOptSlug}/${now}-${safeHelperId}-verification-${safeReqId}.${media.extension}`;
  const downloadToken = randomUUID();
  const file = bucket.file(objectPath);

  await file.save(media.buffer, {
    resumable: false,
    metadata: {
      contentType: media.mimeType,
      cacheControl: 'public,max-age=3600',
      metadata: {
        firebaseStorageDownloadTokens: downloadToken,
        source: 'whatsapp_verification_review',
        identityId: String(identityId || ''),
        requestId: safeReqId,
        helperId: safeHelperId,
      },
    },
  });

  const downloadUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${downloadToken}`;
  return {
    code: 'saved',
    photo: {
      id: `vrev_${now}_${downloadToken.slice(0, 8)}`,
      uri: downloadUrl,
      objectPath,
      uploadedAt: new Date(now).toISOString(),
      uploadedByCustomerId: String(customerId || '').trim(),
      sourceRequestId: safeReqId,
      verificationReviewPhoto: true,
    },
  };
}

async function finalizeVerificationJobReview({
  db,
  admin,
  requestId = '',
  rating,
  comment = '',
  uploadedPhotos = [],
  nowMs = Date.now(),
} = {}) {
  const cleanRequestId = String(requestId || '').trim();
  const numericRating = Number(rating);
  if (!cleanRequestId) return { code: 'missing-request-id' };
  if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
    return { code: 'invalid-rating' };
  }
  const photos = Array.isArray(uploadedPhotos) ? uploadedPhotos.filter(Boolean) : [];
  if (!photos.length) {
    return { code: 'photos-required' };
  }
  const cleanComment = String(comment || '').trim().slice(0, 1000);

  const requestRef = db.collection('serviceRequests').doc(cleanRequestId);
  const preRequestSnap = await requestRef.get();
  if (!preRequestSnap.exists) return { code: 'request-not-found' };
  const preRequest = preRequestSnap.data() || {};
  if (preRequest.isVerificationJob !== true) return { code: 'not-verification-job' };
  if (preRequest.verificationReview?.completedAtMs) {
    return {
      code: 'already-reviewed',
      request: { id: cleanRequestId, ...preRequest },
      verificationReview: preRequest.verificationReview,
    };
  }

  const helperId = String(preRequest.helperAssignment?.helperId || '').trim();
  const serviceId = String(
    (Array.isArray(preRequest.serviceIds) && preRequest.serviceIds[0])
    || preRequest.selectedPackageId
    || preRequest.requestPayload?.serviceIds?.[0]
    || preRequest.requestPayload?.selectedPackageId
    || preRequest.serviceId
    || '',
  ).trim();
  const optionId = String(
    preRequest.selectedOptionId
    || preRequest.requestPayload?.selectedOptionId
    || preRequest.pricingSnapshot?.selectedOptionId
    || '',
  ).trim();

  // Pre-discover any existing helperServices doc IDs for this helper & service so any non-canonical doc ID is included
  let discoveredOfferingIds = [];
  if (helperId && serviceId) {
    const existingSnap = await db.collection('helperServices')
      .where('helperId', '==', helperId)
      .get()
      .catch(() => null);
    if (existingSnap && !existingSnap.empty) {
      const targetSvcToken = normalizeDispatchToken(serviceId);
      const targetOptToken = normalizeDispatchToken(optionId);
      discoveredOfferingIds = existingSnap.docs
        .filter((docSnap) => {
          const data = docSnap.data() || {};
          return normalizeDispatchToken(data.serviceId) === targetSvcToken
            && (!targetOptToken || normalizeDispatchToken(data.optionId) === targetOptToken);
        })
        .map((docSnap) => docSnap.id);
    }
  }

  const canonicalTargetOfferingId = buildCanonicalOfferingDocId(helperId, serviceId, optionId);
  const targetOfferingIds = [...new Set([canonicalTargetOfferingId, ...discoveredOfferingIds].filter(Boolean))];
  const serviceCatalogRef = serviceId ? db.collection('serviceCatalog').doc(serviceId) : null;
  const serviceTokenRef = serviceId && normalizeDispatchToken(serviceId) !== serviceId
    ? db.collection('serviceCatalog').doc(normalizeDispatchToken(serviceId))
    : null;

  return db.runTransaction(async (transaction) => {
    // 1. ALL READS FIRST
    const [requestSnap, primaryCatalogSnap, fallbackCatalogSnap] = await Promise.all([
      transaction.get(requestRef),
      serviceCatalogRef ? transaction.get(serviceCatalogRef) : Promise.resolve(null),
      serviceTokenRef ? transaction.get(serviceTokenRef) : Promise.resolve(null),
    ]);
    if (!requestSnap.exists) return { code: 'request-not-found' };
    const request = requestSnap.data() || {};
    if (request.isVerificationJob !== true) return { code: 'not-verification-job' };
    if (request.verificationReview?.completedAtMs) {
      return {
        code: 'already-reviewed',
        request: { id: cleanRequestId, ...request },
        verificationReview: request.verificationReview,
      };
    }

    const catalogSnap = primaryCatalogSnap?.exists
      ? primaryCatalogSnap
      : (fallbackCatalogSnap?.exists ? fallbackCatalogSnap : null);
    const catalogEntry = catalogSnap?.exists
      ? normalizeServiceCatalogEntry({ id: catalogSnap.id, ...catalogSnap.data() })
      : null;

    const resolvedOpt = catalogEntry && optionId
      ? resolveSelectedServiceOption(catalogEntry, optionId)
      : null;

    const autoApprove = numericRating >= 4;
    const siblingOptionTargets = [];
    if (autoApprove && catalogEntry && resolvedOpt && Array.isArray(resolvedOpt.autoApproveOptionIds)) {
      const seenSiblings = new Set([normalizeDispatchToken(resolvedOpt.id || optionId)]);
      for (const rawSiblingId of resolvedOpt.autoApproveOptionIds) {
        const siblingOpt = resolveSelectedServiceOption(catalogEntry, rawSiblingId);
        const siblingSlug = normalizeDispatchToken(siblingOpt?.id || rawSiblingId);
        if (!siblingSlug || seenSiblings.has(siblingSlug)) continue;
        seenSiblings.add(siblingSlug);
        const siblingOfferingId = buildCanonicalOfferingDocId(helperId, catalogEntry.id, siblingOpt?.id || rawSiblingId);
        if (siblingOfferingId && !targetOfferingIds.includes(siblingOfferingId)) {
          siblingOptionTargets.push({
            offeringId: siblingOfferingId,
            optionId: String(siblingOpt?.id || rawSiblingId).trim(),
            optionTitle: String(siblingOpt?.title || rawSiblingId).trim(),
          });
        }
      }
    }

    const targetOfferingRefs = targetOfferingIds.map((id) => db.collection('helperServices').doc(id));
    const siblingOfferingRefs = siblingOptionTargets.map((item) => db.collection('helperServices').doc(item.offeringId));
    const [targetOfferingSnaps, siblingOfferingSnaps] = await Promise.all([
      Promise.all(targetOfferingRefs.map((ref) => transaction.get(ref))),
      Promise.all(siblingOfferingRefs.map((ref) => transaction.get(ref))),
    ]);

    // 2. COMPUTE & WRITE
    const timestamp = admin.firestore.FieldValue.serverTimestamp();
    const customerId = String(request.customerId || '').trim();
    const resolvedServiceId = String(catalogEntry?.id || serviceId || '').trim();
    const resolvedCategoryId = String(catalogEntry?.categoryId || request.categoryId || '').trim();
    const resolvedServiceName = String(catalogEntry?.label || request.subject || resolvedServiceId || 'Service').trim();
    const resolvedOptionId = String(resolvedOpt?.id || optionId || '').trim();
    const resolvedOptionTitle = String(
      resolvedOpt?.title
      || request.selectedOptionTitle
      || request.requestPayload?.selectedOptionTitle
      || '',
    ).trim();

    const approvedOptionLabels = [];

    if (autoApprove) {
      targetOfferingRefs.forEach((ref, idx) => {
        const snap = targetOfferingSnaps[idx];
        const existingData = snap?.exists ? (snap.data() || {}) : null;
        const mergedPhotos = mergeOfferingPhotos(existingData?.photos || [], photos);
        const targetLabel = resolvedOptionTitle
          ? `${resolvedServiceName} — ${resolvedOptionTitle}`
          : resolvedServiceName;
        if (!approvedOptionLabels.includes(targetLabel)) {
          approvedOptionLabels.push(targetLabel);
        }
        const payload = {
          offeringId: ref.id,
          helperId,
          serviceId: resolvedServiceId,
          categoryId: resolvedCategoryId,
          serviceName: resolvedServiceName,
          optionId: resolvedOptionId,
          optionTitle: resolvedOptionTitle,
          applicationMode: resolvedOptionId ? 'option' : (catalogEntry?.optionApplicationMode === 'unified' ? 'unified' : 'service'),
          status: 'approved',
          approved: true,
          verified: true,
          active: true,
          catalogPublished: catalogEntry ? catalogEntry.active !== false : true,
          catalogActive: catalogEntry ? catalogEntry.active !== false : true,
          catalogApproved: catalogEntry ? catalogEntry.approved !== false : true,
          photos: mergedPhotos,
          approvalSource: 'customer_verification',
          verificationReviewStatus: 'approved',
          verifiedByRequestId: cleanRequestId,
          verifiedByRating: numericRating,
          verifiedAtMs: nowMs,
          customerReviewComment: cleanComment,
          customerReviewPhotos: photos,
          declineReason: '',
          updatedAt: timestamp,
        };
        if (snap?.exists) {
          transaction.set(ref, payload, { merge: true });
        } else {
          transaction.create(ref, {
            ...payload,
            derivedFromBundleIds: [],
            source: 'customer_verification',
            createdAt: timestamp,
          });
        }
      });

      siblingOptionTargets.forEach((sib, idx) => {
        const ref = siblingOfferingRefs[idx];
        const snap = siblingOfferingSnaps[idx];
        const existingData = snap?.exists ? (snap.data() || {}) : null;
        const mergedPhotos = mergeOfferingPhotos(existingData?.photos || [], photos);
        const sibLabel = sib.optionTitle
          ? `${resolvedServiceName} — ${sib.optionTitle}`
          : resolvedServiceName;
        if (!approvedOptionLabels.includes(sibLabel)) {
          approvedOptionLabels.push(sibLabel);
        }
        const payload = {
          offeringId: ref.id,
          helperId,
          serviceId: resolvedServiceId,
          categoryId: resolvedCategoryId,
          serviceName: resolvedServiceName,
          optionId: sib.optionId,
          optionTitle: sib.optionTitle,
          applicationMode: 'option',
          status: 'approved',
          approved: true,
          verified: true,
          active: true,
          catalogPublished: catalogEntry ? catalogEntry.active !== false : true,
          catalogActive: catalogEntry ? catalogEntry.active !== false : true,
          catalogApproved: catalogEntry ? catalogEntry.approved !== false : true,
          photos: mergedPhotos,
          approvalSource: 'linked_option_auto_approval',
          linkedFromOptionId: resolvedOptionId,
          verificationReviewStatus: 'approved',
          verifiedByRequestId: cleanRequestId,
          verifiedByRating: numericRating,
          verifiedAtMs: nowMs,
          declineReason: '',
          updatedAt: timestamp,
        };
        if (snap?.exists) {
          transaction.set(ref, payload, { merge: true });
        } else {
          transaction.create(ref, {
            ...payload,
            derivedFromBundleIds: [],
            source: 'linked_option_auto_approval',
            createdAt: timestamp,
          });
        }
      });
    } else {
      targetOfferingRefs.forEach((ref, idx) => {
        const snap = targetOfferingSnaps[idx];
        if (!snap?.exists) return;
        const existingData = snap.data() || {};
        const mergedPhotos = mergeOfferingPhotos(existingData.photos || [], photos);
        transaction.set(ref, {
          photos: mergedPhotos,
          customerReviewPhotos: photos,
          customerReviewComment: cleanComment,
          verificationReviewStatus: 'needs_admin_review',
          lastVerificationReview: {
            requestId: cleanRequestId,
            rating: numericRating,
            comment: cleanComment,
            photos,
            outcome: 'needs_admin_review',
            submittedAtMs: nowMs,
          },
          updatedAt: timestamp,
        }, { merge: true });
      });
    }

    const reviewRecord = {
      completedAtMs: nowMs,
      rating: numericRating,
      comment: cleanComment,
      photos,
      outcome: autoApprove ? 'approved' : 'needs_admin_review',
      approvedOptionLabels,
      targetOfferingIds,
      linkedSiblingOfferingIds: siblingOptionTargets.map((s) => s.offeringId),
    };

    transaction.update(requestRef, {
      verificationApprovalStatus: autoApprove ? 'approved' : 'needs_admin_review',
      verificationReview: reviewRecord,
      customerRatedHelper: true,
      ratings: {
        ...(request.ratings || {}),
        customer: {
          score: numericRating,
          comment: cleanComment,
          ratedBy: customerId,
          verificationJob: true,
          createdAt: timestamp,
          createdAtMs: nowMs,
        },
      },
      updatedAt: timestamp,
    });

    return {
      code: autoApprove ? 'approved' : 'needs_admin_review',
      helperId,
      serviceId: resolvedServiceId,
      optionId: resolvedOptionId,
      serviceName: resolvedServiceName,
      optionTitle: resolvedOptionTitle,
      approvedOptionLabels,
      verificationReview: reviewRecord,
      request: { id: cleanRequestId, ...request },
    };
  });
}

module.exports = {
  VERIFICATION_REVIEW_TTL_MS,
  buildCanonicalOfferingDocId,
  buildVerificationCommentPrompt,
  buildVerificationPhotoPrompt,
  buildVerificationRatingPrompt,
  finalizeVerificationJobReview,
  mergeOfferingPhotos,
  parseVerificationReviewStarReply,
  uploadVerificationReviewWorkPhoto,
};
