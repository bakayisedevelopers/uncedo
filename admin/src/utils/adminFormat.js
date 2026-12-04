export function toTimestampMs(value) {
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.seconds === 'number') return value.seconds * 1000;
  const parsed = Date.parse(String(value || '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatCount(value) {
  return new Intl.NumberFormat('en-ZA').format(Number(value || 0));
}

export function formatCurrencyZar(amount, { minorUnits = false } = {}) {
  const numeric = Number(amount || 0);
  const safeValue = Number.isFinite(numeric)
    ? (minorUnits ? numeric / 100 : numeric)
    : 0;
  return new Intl.NumberFormat('en-ZA', {
    style: 'currency',
    currency: 'ZAR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safeValue);
}

export function formatShortDate(value, fallback = 'Not recorded') {
  const ms = toTimestampMs(value);
  if (!ms) return fallback;
  return new Intl.DateTimeFormat('en-ZA', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(ms));
}

export function formatDateTime(value, fallback = 'Not recorded') {
  const ms = toTimestampMs(value);
  if (!ms) return fallback;
  return new Intl.DateTimeFormat('en-ZA', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function formatRelativeTime(value, nowMs = Date.now()) {
  const ms = toTimestampMs(value);
  if (!ms) return 'No timestamp';
  const diffSec = Math.round((nowMs - ms) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return formatShortDate(ms);
}

export function formatRequestStatusLabel(status = '') {
  const normalized = String(status || '').trim().toLowerCase();
  if (!normalized) return 'Unknown';
  const labels = {
    collecting_details: 'Collecting details',
    matching: 'Matching helper',
    helper_found: 'Offer sent',
    accepted: 'Accepted',
    in_progress: 'In progress',
    arrived: 'Helper arrived',
    completed: 'Completed',
    cancelled: 'Cancelled',
    expired: 'Expired',
    no_helper_available: 'No helper found',
  };
  return labels[normalized] || normalized.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function requestStatusTextClass(status = '') {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'completed' || normalized === 'accepted' || normalized === 'arrived') {
    return 'text-emerald-400';
  }
  if (normalized === 'matching' || normalized === 'helper_found' || normalized === 'in_progress' || normalized === 'collecting_details') {
    return 'text-amber-400';
  }
  if (normalized === 'cancelled' || normalized === 'expired' || normalized === 'no_helper_available') {
    return 'text-rose-400';
  }
  return 'text-slate-300';
}

export function customerPrimaryAddress(profile = {}) {
  return (
    profile.customerProfile?.serviceAddress
    || profile.homeAddress
    || profile.address
    || profile.city
    || ''
  );
}

export function extractCoordinatesLabel(profile = {}) {
  const candidates = [
    profile.customerProfile?.serviceLocation,
    profile.serviceLocation,
    profile.homeLocation,
    profile.location,
  ];
  for (const loc of candidates) {
    if (!loc || typeof loc !== 'object') continue;
    const lat = Number(loc.latitude ?? loc.lat);
    const lng = Number(loc.longitude ?? loc.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    }
  }
  return '';
}

export function resolveHelperClearanceMeta(profile = {}) {
  const status = String(profile.policeClearanceStatus || 'missing').trim().toLowerCase();
  if (status === 'pending' || status === 'uploading') {
    return { label: 'Awaiting review', code: status, textClass: 'text-amber-400', pending: true, approved: false };
  }
  if (status === 'approved') {
    return { label: 'Approved', code: status, textClass: 'text-emerald-400', pending: false, approved: true };
  }
  if (status === 'resubmission_required') {
    return { label: 'Replacement requested', code: status, textClass: 'text-rose-400', pending: false, approved: false };
  }
  if (status === 'expired') {
    return { label: 'Expired', code: status, textClass: 'text-rose-400', pending: false, approved: false };
  }
  if (status === 'failed') {
    return { label: 'Upload failed', code: status, textClass: 'text-rose-400', pending: false, approved: false };
  }
  return { label: 'Not submitted', code: 'missing', textClass: 'text-slate-400', pending: false, approved: false };
}

export function resolveHelperAgreementMeta(profile = {}) {
  const activeRole = String(profile?.activeRole || profile?.role || '').toLowerCase();
  if (activeRole && activeRole !== 'helper') {
    return { label: 'Not applicable', current: false, textClass: 'text-slate-400' };
  }

  const agreement = profile?.agreement || {};
  const acceptedVersion = String(agreement.acceptedVersion || '').trim();
  const requiredVersion = String(agreement.requiredVersion || '').trim();
  const isCurrent = Boolean(
    acceptedVersion
      && requiredVersion
      && acceptedVersion === requiredVersion
      && (
        agreement.currentVersionAccepted === true
        || agreement.acceptedCurrentVersion === true
        || acceptedVersion === requiredVersion
      ),
  );

  if (isCurrent) {
    return { label: `Current (v${acceptedVersion})`, current: true, textClass: 'text-emerald-400' };
  }

  return {
    label: requiredVersion ? `Needs v${requiredVersion}` : 'Pending signature',
    current: false,
    textClass: 'text-amber-400',
  };
}

export function resolveHelperAccountMeta(profile = {}) {
  const adminStatus = String(profile.adminStatus || '').trim().toLowerCase();
  if (profile.suspended || profile.blocked || adminStatus === 'suspended') {
    return { label: 'Suspended', textClass: 'text-rose-400', suspended: true, frozen: false, verified: false };
  }
  if (profile.matchingFrozen || profile.dispatchPaused) {
    return { label: 'Safety freeze', textClass: 'text-amber-300', suspended: false, frozen: true, verified: false };
  }
  const verification = String(profile.verificationStatus || '').toLowerCase();
  if (verification === 'verified') {
    return { label: 'Verified', textClass: 'text-emerald-400', suspended: false, frozen: false, verified: true };
  }
  if (verification === 'rejected') {
    return { label: 'Rejected', textClass: 'text-rose-400', suspended: false, frozen: false, verified: false };
  }
  return { label: 'Pending review', textClass: 'text-amber-400', suspended: false, frozen: false, verified: false };
}
