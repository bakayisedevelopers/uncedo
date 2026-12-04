'use strict';

function isPrivateWhatsAppMediaPath(value) {
  return /^whatsapp-private\/[a-f0-9]{64}\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/.test(String(value || ''));
}

function isPrivateAdminOutboundPath(value, identityId = '') {
  const safeId = String(identityId || '').trim();
  if (!safeId || !/^[A-Za-z0-9_-]{8,128}$/.test(safeId)) return false;
  const path = String(value || '');
  if (path.includes('..') || !path.startsWith(`whatsapp-private/admin-outbound/${safeId}/`)) return false;
  return /^whatsapp-private\/admin-outbound\/[A-Za-z0-9_-]{8,128}\/[A-Za-z0-9._-]{3,220}$/.test(path);
}

async function createWhatsAppSupportMediaUrl({ db, storageBucket, ticketId, messageId, now = Date.now() } = {}) {
  const safeTicketId = String(ticketId || '').trim();
  const safeMessageId = String(messageId || '').trim();
  if (!db || !storageBucket?.file || !/^wa_support_[a-f0-9]{32}$/.test(safeTicketId)
    || !(/^(?:wa_[a-f0-9]{64}|admin_[A-Za-z0-9_-]{8,100})$/.test(safeMessageId))) {
    return { code: 'invalid-reference' };
  }
  const ticketRef = db.collection('supportTickets').doc(safeTicketId);
  const ticketSnapshot = await ticketRef.get();
  if (!ticketSnapshot.exists) return { code: 'not-found' };
  const ticket = ticketSnapshot.data() || {};
  const messageSnapshot = await ticketRef.collection('messages').doc(safeMessageId).get();
  if (!messageSnapshot.exists) return { code: 'not-found' };
  const media = messageSnapshot.data()?.media || {};
  const assetId = String(media.assetId || '').trim();

  if (!assetId && safeMessageId.startsWith('admin_') && media.storagePath) {
    if (!isPrivateAdminOutboundPath(media.storagePath, ticket.identityId)) {
      return { code: 'media-not-authorized' };
    }
    const expiresAtMs = now + 5 * 60 * 1000;
    const [url] = await storageBucket.file(media.storagePath).getSignedUrl({ action: 'read', expires: expiresAtMs, version: 'v4' });
    return { code: 'available', url, expiresAtMs, mimeType: String(media.mimeType || 'application/octet-stream') };
  }

  if (!/^wa_[a-f0-9]{64}$/.test(assetId)) return { code: 'media-not-found' };
  const assetSnapshot = await db.collection('whatsappMediaAssets').doc(assetId).get();
  if (!assetSnapshot.exists) return { code: 'media-not-found' };
  const asset = assetSnapshot.data() || {};
  if (String(asset.identityId || '') !== String(ticket.identityId || '')
    || String(asset.supportTicketId || '') !== safeTicketId
    || !isPrivateWhatsAppMediaPath(asset.storagePath)
    || String(media.storagePath || '') !== String(asset.storagePath || '')
    || String(asset.status || '') !== 'stored') return { code: 'media-not-authorized' };

  const expiresAtMs = now + 5 * 60 * 1000;
  const [url] = await storageBucket.file(asset.storagePath).getSignedUrl({ action: 'read', expires: expiresAtMs, version: 'v4' });
  return { code: 'available', url, expiresAtMs, mimeType: String(asset.mimeType || 'application/octet-stream') };
}

module.exports = { createWhatsAppSupportMediaUrl, isPrivateAdminOutboundPath, isPrivateWhatsAppMediaPath };
