'use strict';

function isTesterFlagEnabled(value) {
  return value === true || String(value || '').trim().toLowerCase() === 'true';
}

function isHelperTester(helper = {}) {
  if (!helper || typeof helper !== 'object') return false;
  return isTesterFlagEnabled(helper.isTester);
}

function rankEligibleHelpersWithTesterBypass({
  eligibleHelpers = [],
  requestLocation = null,
  maxRadiusKm = 70,
  distanceBands = [],
  getLiveLocationSnapshot,
  computeDistanceKm,
  getDispatchDistanceBand,
  rankHelpersWithFairness,
} = {}) {
  if (!requestLocation) {
    return rankHelpersWithFairness(eligibleHelpers);
  }

  const helpersByBand = new Map((Array.isArray(distanceBands) ? distanceBands : []).map((band) => [band.key, []]));
  const testerGlobalHelpers = [];

  (Array.isArray(eligibleHelpers) ? eligibleHelpers : []).forEach((helper) => {
    const tester = isHelperTester(helper);
    const helperLocation = getLiveLocationSnapshot(helper);
    if (!helperLocation) {
      if (tester) {
        testerGlobalHelpers.push({
          ...helper,
          dispatchDistanceKm: null,
          dispatchDistanceBand: 'tester_global',
        });
      }
      return;
    }

    const distanceKm = computeDistanceKm(requestLocation, helperLocation);
    if (!Number.isFinite(distanceKm) || distanceKm > maxRadiusKm) {
      if (tester) {
        testerGlobalHelpers.push({
          ...helper,
          dispatchDistanceKm: Number.isFinite(distanceKm) ? Number(distanceKm.toFixed(3)) : null,
          dispatchDistanceBand: 'tester_global',
        });
      }
      return;
    }

    const band = getDispatchDistanceBand(distanceKm);
    if (!band) {
      if (tester) {
        testerGlobalHelpers.push({
          ...helper,
          dispatchDistanceKm: Number(distanceKm.toFixed(3)),
          dispatchDistanceBand: 'tester_global',
        });
      }
      return;
    }

    helpersByBand.get(band.key)?.push({
      ...helper,
      dispatchDistanceKm: Number(distanceKm.toFixed(3)),
      dispatchDistanceBand: band.key,
    });
  });

  const orderedLocal = (Array.isArray(distanceBands) ? distanceBands : []).flatMap((band) => {
    const bandHelpers = helpersByBand.get(band.key) || [];
    if (!bandHelpers.length) {
      return [];
    }
    return rankHelpersWithFairness(bandHelpers);
  });

  if (!testerGlobalHelpers.length) {
    return orderedLocal;
  }

  return [...orderedLocal, ...rankHelpersWithFairness(testerGlobalHelpers)];
}

function buildTesterArrivalPinWhatsAppText({
  refPrefix = '',
  serviceName = '',
  arrivalPin = '',
} = {}) {
  const cleanPin = String(arrivalPin || '').trim();
  if (!cleanPin) return '';
  const cleanService = String(serviceName || 'your Uncedo service').trim() || 'your Uncedo service';
  const safePrefix = String(refPrefix || '');
  return `${safePrefix}🧪 *Tester Mode — Arrival PIN: ${cleanPin}*\nYour helper profile is marked as a tester. Enter this 6-digit PIN to confirm arrival and start *${cleanService}* without asking the customer.`;
}

function shouldSendTesterArrivalPinWhatsApp({
  status = '',
  beforeStatus = '',
  assignedHelperIsTester = false,
  arrivalPin = '',
} = {}) {
  return String(status || '').trim().toLowerCase() === 'arrived'
    && String(beforeStatus || '').trim().toLowerCase() !== 'arrived'
    && Boolean(assignedHelperIsTester)
    && Boolean(String(arrivalPin || '').trim());
}

module.exports = {
  buildTesterArrivalPinWhatsAppText,
  isHelperTester,
  isTesterFlagEnabled,
  rankEligibleHelpersWithTesterBypass,
  shouldSendTesterArrivalPinWhatsApp,
};
