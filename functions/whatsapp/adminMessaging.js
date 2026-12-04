'use strict';

const { createHash } = require('node:crypto');
const { hasValidSignature } = require('./mediaProcessor');
const {
  buildAdminMessageTemplateComponents,
  buildCaseNoticeTemplateComponents,
  buildSupportReplyTemplateComponents,
} = require('./templatePayloads');

const ADMIN_MEDIA_RULES = Object.freeze({
  'image/jpeg': { mediaType: 'image', signatures: ['jpeg'], maxBytes: 5 * 1024 * 1024, ext: 'jpg' },
  'image/png': { mediaType: 'image', signatures: ['png'], maxBytes: 5 * 1024 * 1024, ext: 'png' },
  'image/webp': { mediaType: 'image', signatures: ['webp'], maxBytes: 5 * 1024 * 1024, ext: 'webp' },
  'application/pdf': { mediaType: 'document', signatures: ['pdf'], maxBytes: 10 * 1024 * 1024, ext: 'pdf' },
  'text/plain': { mediaType: 'document', signatures: ['text'], maxBytes: 2 * 1024 * 1024, ext: 'txt' },
  'application/msword': { mediaType: 'document', signatures: ['ole'], maxBytes: 10 * 1024 * 1024, ext: 'doc' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    mediaType: 'document',
    signatures: ['zip'],
    maxBytes: 10 * 1024 * 1024,
    ext: 'docx',
  },
});

function stableId(seed) {
  return createHash('sha256').update(String(seed || '')).digest('hex').slice(0, 32);
}

function cleanText(value, max = 3500) {
  return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function parseAndValidateAdminAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)) return null;
  const mimeType = String(attachment.mimeType || '').split(';')[0].trim().toLowerCase();
  const rule = ADMIN_MEDIA_RULES[mimeType];
  if (!rule) {
    throw Object.assign(
      new Error('Unsupported attachment type. Use JPG, PNG, WEBP, PDF, TXT, DOC, or DOCX.'),
      { code: 'invalid-argument' },
    );
  }
  const rawBase64 = String(attachment.base64Data || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!rawBase64) {
    throw Object.assign(new Error('Attachment file data is empty.'), { code: 'invalid-argument' });
  }
  const buffer = Buffer.from(rawBase64, 'base64');
  if (!buffer.length || buffer.length > rule.maxBytes) {
    throw Object.assign(
      new Error(`Attachment exceeds the maximum size (${Math.round(rule.maxBytes / (1024 * 1024))} MB).`),
      { code: 'invalid-argument' },
    );
  }
  if (!hasValidSignature(buffer, rule.signatures)) {
    throw Object.assign(
      new Error('Attachment file contents do not match the declared file type.'),
      { code: 'invalid-argument' },
    );
  }
  const safeFilename = String(attachment.filename || `attachment.${rule.ext}`)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 120) || `attachment.${rule.ext}`;

  return {
    buffer,
    mimeType,
    mediaType: rule.mediaType,
    filename: safeFilename,
    size: buffer.length,
  };
}

async function resolveTargetWhatsAppIdentity({
  db,
  identityId = '',
  targetUid = '',
  guestPrincipalId = '',
  ticketId = '',
  expectedPhoneNumberId = '',
} = {}) {
  let resolvedIdentityId = String(identityId || '').trim();
  let ticketSnap = null;
  let ticket = null;

  if (ticketId) {
    ticketSnap = await db.collection('supportTickets').doc(ticketId).get();
    if (!ticketSnap.exists) return { code: 'ticket-not-found' };
    ticket = ticketSnap.data() || {};
    if (!resolvedIdentityId) resolvedIdentityId = String(ticket.identityId || '').trim();
  }

  if (!resolvedIdentityId && targetUid) {
    const linkSnap = await db.collection('whatsappUserLinks').doc(targetUid).get().catch(() => null);
    resolvedIdentityId = String(linkSnap?.data()?.identityId || '').trim();
    if (!resolvedIdentityId) {
      const byUidSnap = await db.collection('whatsappIdentities')
        .where('linkedFirebaseUid', '==', targetUid)
        .limit(3)
        .get()
        .catch(() => null);
      const match = (byUidSnap?.docs || []).find((d) => !expectedPhoneNumberId || String(d.data()?.phoneNumberId || '') === expectedPhoneNumberId)
        || byUidSnap?.docs?.[0];
      resolvedIdentityId = match?.id || '';
    }
  }

  if (!resolvedIdentityId && guestPrincipalId) {
    const byGuestSnap = await db.collection('whatsappIdentities')
      .where('guestPrincipalId', '==', guestPrincipalId)
      .limit(3)
      .get()
      .catch(() => null);
    const match = (byGuestSnap?.docs || []).find((d) => !expectedPhoneNumberId || String(d.data()?.phoneNumberId || '') === expectedPhoneNumberId)
      || byGuestSnap?.docs?.[0];
    resolvedIdentityId = match?.id || '';
  }

  if (!resolvedIdentityId) return { code: 'identity-missing', ticket, ticketSnap };

  const identitySnap = await db.collection('whatsappIdentities').doc(resolvedIdentityId).get();
  if (!identitySnap.exists) return { code: 'identity-missing', ticket, ticketSnap };
  const identity = identitySnap.data() || {};
  if (!identity.waId || (expectedPhoneNumberId && String(identity.phoneNumberId || '') !== expectedPhoneNumberId)) {
    return { code: 'identity-invalid', ticket, ticketSnap };
  }

  const conversationSnap = await db.collection('whatsappConversations').doc(resolvedIdentityId).get().catch(() => null);
  const conversation = conversationSnap?.exists ? (conversationSnap.data() || {}) : {};

  return {
    code: 'found',
    identityId: resolvedIdentityId,
    identity,
    conversation,
    ticket,
  };
}

function selectTemplateForAdminOutbound({
  templateKind = 'auto',
  parsedAttachment = null,
  text = '',
  contextLabel = 'Uncedo Support',
  caseReference = '',
  caseSubject = 'Account & Case Update',
  statusSummary = 'Review update from Uncedo Support',
  approvedTemplateNames = [],
  env = process.env,
} = {}) {
  const approved = new Set(Array.isArray(approvedTemplateNames) ? approvedTemplateNames : []);
  const kind = String(templateKind || 'auto').trim().toLowerCase();

  if (kind === 'case_notice') {
    const name = String(env.WHATSAPP_CASE_NOTICE_TEMPLATE_NAME || 'uncedo_case_notice').trim();
    const languageCode = String(env.WHATSAPP_CASE_NOTICE_TEMPLATE_LANGUAGE || 'en_US').trim();
    if (!name || !approved.has(name)) {
      return { code: 'template-not-approved', templateName: name };
    }
    const cleanBody = cleanText(text, 900);
    const cleanSummary = cleanText(statusSummary, 200);
    const combinedSummary = cleanBody
      ? (cleanSummary && cleanSummary !== 'Review update from Uncedo Support' && cleanSummary !== 'Message from Uncedo Support' && !cleanBody.startsWith(cleanSummary)
        ? `${cleanSummary} — ${cleanBody}`
        : cleanBody)
      : (cleanSummary || 'Update logged by Uncedo Support');
    return {
      code: 'ok',
      templateName: name,
      languageCode,
      components: buildCaseNoticeTemplateComponents({
        caseReference: caseReference || 'UNC-SUPPORT',
        caseSubject: caseSubject || 'Account & Case Update',
        statusSummary: combinedSummary,
      }),
    };
  }

  const safeReferenceCode = cleanText(caseReference || 'UNCEDO-OPS', 120) || 'UNCEDO-OPS';

  if (parsedAttachment?.mediaType === 'image') {
    const name = String(env.WHATSAPP_ADMIN_MESSAGE_IMAGE_TEMPLATE_NAME || 'uncedo_admin_message_image').trim();
    const languageCode = String(env.WHATSAPP_ADMIN_MESSAGE_IMAGE_TEMPLATE_LANGUAGE || 'en_US').trim();
    if (!name || !approved.has(name)) {
      return { code: 'template-not-approved', templateName: name };
    }
    return {
      code: 'ok',
      requiresMediaUpload: true,
      templateName: name,
      languageCode,
      buildComponents: (mediaId) => buildAdminMessageTemplateComponents({
        mediaType: 'image',
        mediaId,
        contextLabel,
        messageText: text,
        referenceCode: safeReferenceCode,
      }),
    };
  }

  if (parsedAttachment?.mediaType === 'document') {
    const name = String(env.WHATSAPP_ADMIN_MESSAGE_DOCUMENT_TEMPLATE_NAME || 'uncedo_admin_message_document').trim();
    const languageCode = String(env.WHATSAPP_ADMIN_MESSAGE_DOCUMENT_TEMPLATE_LANGUAGE || 'en_US').trim();
    if (!name || !approved.has(name)) {
      return { code: 'template-not-approved', templateName: name };
    }
    return {
      code: 'ok',
      requiresMediaUpload: true,
      templateName: name,
      languageCode,
      buildComponents: (mediaId) => buildAdminMessageTemplateComponents({
        mediaType: 'document',
        mediaId,
        filename: parsedAttachment.filename,
        contextLabel,
        messageText: text,
        referenceCode: safeReferenceCode,
      }),
    };
  }

  const adminTextName = String(env.WHATSAPP_ADMIN_MESSAGE_TEMPLATE_NAME || 'uncedo_admin_message').trim();
  const adminTextLang = String(env.WHATSAPP_ADMIN_MESSAGE_TEMPLATE_LANGUAGE || 'en_US').trim();
  if (adminTextName && approved.has(adminTextName)) {
    return {
      code: 'ok',
      templateName: adminTextName,
      languageCode: adminTextLang,
      components: buildAdminMessageTemplateComponents({
        mediaType: 'text',
        contextLabel,
        messageText: text,
        referenceCode: safeReferenceCode,
      }),
    };
  }

  const fallbackReplyName = String(env.WHATSAPP_SUPPORT_REPLY_TEMPLATE_NAME || '').trim();
  const fallbackReplyLang = String(env.WHATSAPP_SUPPORT_REPLY_TEMPLATE_LANGUAGE || 'en_US').trim();
  if (fallbackReplyName && approved.has(fallbackReplyName)) {
    return {
      code: 'ok',
      templateName: fallbackReplyName,
      languageCode: fallbackReplyLang,
      components: buildSupportReplyTemplateComponents(text),
    };
  }

  return { code: 'template-not-approved', templateName: adminTextName || 'uncedo_admin_message' };
}

async function executeSendAdminDirectWhatsAppMessage({
  db,
  admin,
  storageBucket = null,
  adminUid,
  data = {},
  getWhatsAppMetaClient,
  getWhatsAppSecrets,
  isWithinCustomerServiceWindow,
  classifyMetaDeliveryError,
  reconcileWhatsAppDeliveryStatuses,
  retentionDaysMs = 180 * 24 * 60 * 60 * 1000,
  env = process.env,
} = {}) {
  const replyId = String(data.replyId || '').trim();
  const text = cleanText(data.text, 3500);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(replyId) || !text) {
    throw Object.assign(new Error('A valid replyId and message text are required.'), { code: 'invalid-argument' });
  }

  const ticketId = String(data.ticketId || '').trim();
  const targetUid = String(data.targetUid || '').trim();
  const identityIdInput = String(data.identityId || '').trim();
  const guestPrincipalId = String(data.guestPrincipalId || '').trim();
  if (!ticketId && !targetUid && !identityIdInput && !guestPrincipalId) {
    throw Object.assign(new Error('A target user, WhatsApp identity, or support ticket is required.'), { code: 'invalid-argument' });
  }

  const parsedAttachment = parseAndValidateAdminAttachment(data.attachment);
  const secrets = getWhatsAppSecrets();
  const resolved = await resolveTargetWhatsAppIdentity({
    db,
    identityId: identityIdInput,
    targetUid,
    guestPrincipalId,
    ticketId,
    expectedPhoneNumberId: String(secrets.phoneNumberId || ''),
  });

  if (resolved.code !== 'found') {
    const errMsg = resolved.code === 'ticket-not-found'
      ? 'Support ticket not found.'
      : 'This participant does not have an active WhatsApp thread on this sender number.';
    throw Object.assign(new Error(errMsg), { code: resolved.code === 'ticket-not-found' ? 'not-found' : 'failed-precondition' });
  }

  const { identityId, identity, conversation, ticket } = resolved;
  const recipientWaId = String(identity.waId);
  const lastInboundAtMs = Number(conversation.lastInboundMessageAtMs || 0);
  const inWindow = isWithinCustomerServiceWindow(lastInboundAtMs);

  let storagePath = '';
  if (parsedAttachment && storageBucket) {
    storagePath = `whatsapp-private/admin-outbound/${identityId}/${replyId}_${parsedAttachment.filename}`;
    await storageBucket.file(storagePath).save(parsedAttachment.buffer, {
      contentType: parsedAttachment.mimeType,
      resumable: false,
      metadata: {
        metadata: {
          uploadedBy: adminUid,
          identityId,
          ticketId: ticketId || '',
        },
      },
    });
  }

  const contextLabel = cleanText(data.contextLabel || (ticket?.category === 'safety_incident' ? 'Uncedo Safety Team' : 'Uncedo Support'), 60);
  const caseReference = cleanText(data.referenceCode || ticket?.caseReference || '', 40);
  const caseSubject = cleanText(data.caseSubject || 'Case & Safety Update', 80);
  const statusSummary = cleanText(data.statusSummary || 'Message from Uncedo Support', 120);

  let templatePlan = null;
  if (!inWindow) {
    templatePlan = selectTemplateForAdminOutbound({
      templateKind: data.templateKind || (ticket?.category === 'safety_incident' ? 'case_notice' : 'auto'),
      parsedAttachment,
      text,
      contextLabel,
      caseReference,
      caseSubject,
      statusSummary,
      approvedTemplateNames: secrets.approvedTemplateNames || [],
      env,
    });
    if (templatePlan.code !== 'ok') {
      throw Object.assign(
        new Error(`Outside the 24h WhatsApp window, approved template "${templatePlan.templateName}" is required.`),
        { code: 'failed-precondition' },
      );
    }
  }

  const outboundDocId = `wa_adm_${stableId(`${identityId}:${replyId}`)}`;
  const outboundRef = db.collection('whatsappMessages').doc(outboundDocId);
  const ticketRef = ticketId ? db.collection('supportTickets').doc(ticketId) : null;
  const ticketMessageRef = ticketRef ? ticketRef.collection('messages').doc(`admin_${replyId}`) : null;

  const claimResult = await db.runTransaction(async (transaction) => {
    const existingOutbound = await transaction.get(outboundRef);
    if (existingOutbound.exists) return { code: 'already-sent' };
    const nowTs = admin.firestore.FieldValue.serverTimestamp();
    const nowMs = Date.now();
    const mediaMeta = parsedAttachment ? {
      mimeType: parsedAttachment.mimeType,
      mediaType: parsedAttachment.mediaType,
      filename: parsedAttachment.filename,
      size: parsedAttachment.size,
      ...(storagePath ? { storagePath } : {}),
    } : null;

    transaction.create(outboundRef, {
      eventId: outboundDocId,
      identityId,
      requestId: String(data.requestId || ticket?.requestId || '').trim() || null,
      ticketId: ticketId || null,
      replyId,
      to: recipientWaId,
      phoneNumberId: String(identity.phoneNumberId || secrets.phoneNumberId || ''),
      direction: 'outbound',
      senderCategory: 'support',
      type: inWindow ? (parsedAttachment ? parsedAttachment.mediaType : 'human_support_reply') : 'template',
      ...(templatePlan?.templateName ? { templateName: templatePlan.templateName } : {}),
      text,
      ...(mediaMeta ? { media: mediaMeta } : {}),
      status: 'sending',
      createdBy: adminUid,
      createdAtMs: nowMs,
      retentionExpiresAtMs: nowMs + retentionDaysMs,
      createdAt: nowTs,
    });

    if (ticketRef && ticketMessageRef) {
      transaction.create(ticketMessageRef, {
        messageId: replyId,
        senderType: 'admin',
        senderUid: adminUid,
        text,
        type: parsedAttachment ? parsedAttachment.mediaType : 'text',
        ...(mediaMeta ? { media: mediaMeta } : {}),
        deliveryStatus: 'sending',
        createdAt: nowTs,
        createdAtMs: nowMs,
      });
      const currentStatus = String(ticket?.status || '').toLowerCase();
      if (!['resolved', 'closed'].includes(currentStatus)) {
        transaction.set(ticketRef, {
          status: 'waiting_on_customer',
          lastMessageAtMs: nowMs,
          lastMessageSenderType: 'admin',
          updatedAt: nowTs,
        }, { merge: true });
        if (ticket?.keepAiActive !== true) {
          transaction.set(db.collection('whatsappConversations').doc(identityId), {
            currentMode: 'human_handoff',
            activeSupportTicketId: ticketId,
            humanHandoff: true,
            updatedAt: nowTs,
          }, { merge: true });
        }
      }
    }

    transaction.create(db.collection('auditEvents').doc(`audit_${stableId(`admin-direct:${outboundDocId}`)}`), {
      eventType: 'admin_direct_whatsapp_message',
      actorUid: adminUid,
      identityId,
      targetUid: targetUid || String(identity.linkedFirebaseUid || ''),
      ticketId: ticketId || null,
      hasAttachment: Boolean(parsedAttachment),
      inWindow,
      templateName: templatePlan?.templateName || null,
      createdAt: nowTs,
    });

    return { code: 'claimed' };
  });

  if (claimResult.code === 'already-sent') {
    return {
      sent: true,
      idempotent: true,
      messageId: outboundDocId,
      identityId,
      ticketId: ticketId || '',
      deliveryMode: inWindow ? 'direct' : 'template',
    };
  }

  try {
    const { client } = getWhatsAppMetaClient();
    let delivery;
    if (inWindow) {
      if (parsedAttachment) {
        delivery = await client.sendMedia({
          to: recipientWaId,
          buffer: parsedAttachment.buffer,
          mimeType: parsedAttachment.mimeType,
          mediaType: parsedAttachment.mediaType,
          filename: parsedAttachment.filename,
          caption: text.slice(0, 1024),
          lastInboundAtMs,
        });
      } else {
        delivery = await client.sendText({
          to: recipientWaId,
          text,
          lastInboundAtMs,
        });
      }
    } else {
      let components = templatePlan.components;
      if (templatePlan.requiresMediaUpload && parsedAttachment) {
        const uploaded = await client.uploadTemplateMedia({
          to: recipientWaId,
          buffer: parsedAttachment.buffer,
          mimeType: parsedAttachment.mimeType,
          mediaType: parsedAttachment.mediaType,
          filename: parsedAttachment.filename,
        });
        components = templatePlan.buildComponents(uploaded.mediaId);
      }
      delivery = await client.sendTemplate({
        to: recipientWaId,
        name: templatePlan.templateName,
        languageCode: templatePlan.languageCode,
        components,
      });
    }

    await outboundRef.set({
      status: 'sent',
      metaMessageId: delivery.messageId || null,
      sentAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    if (typeof reconcileWhatsAppDeliveryStatuses === 'function') {
      await reconcileWhatsAppDeliveryStatuses({
        metaMessageId: delivery.messageId,
        recipientId: recipientWaId,
        messageRef: outboundRef,
      }).catch(() => null);
    }

    if (ticketMessageRef) {
      await ticketMessageRef.set({
        deliveryStatus: 'sent',
        metaMessageId: delivery.messageId || null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => null);
    }

    return {
      sent: true,
      idempotent: false,
      messageId: outboundDocId,
      metaMessageId: delivery.messageId || '',
      identityId,
      ticketId: ticketId || '',
      deliveryMode: inWindow ? (parsedAttachment ? 'media' : 'text') : 'template',
      templateName: templatePlan?.templateName || '',
    };
  } catch (error) {
    const deliveryStatus = typeof classifyMetaDeliveryError === 'function'
      ? classifyMetaDeliveryError(error)
      : 'failed';
    await outboundRef.set({
      status: deliveryStatus,
      deliveryStatus,
      errorCode: String(error?.code || 'meta_delivery_unknown').slice(0, 100),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => null);
    if (ticketMessageRef) {
      await ticketMessageRef.set({
        deliveryStatus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => null);
    }
    throw Object.assign(
      new Error(
        deliveryStatus === 'outcome_unknown'
          ? 'WhatsApp could not confirm message delivery. Held to avoid duplicate sends.'
          : (error?.message || 'WhatsApp delivery failed.'),
      ),
      { code: 'unavailable' },
    );
  }
}

async function executeReviewWhatsAppSafetyCase({
  db,
  admin,
  adminUid,
  data = {},
  onHelperFreezeUpdated,
  sendParticipantNotice,
  createUserNotificationOnce,
} = {}) {
  const ticketId = String(data.ticketId || '').trim();
  const decision = String(data.decision || '').trim().toLowerCase();
  const adminNotes = cleanText(data.adminNotes || '', 1000);
  const notifyParticipant = data.notifyParticipant !== false;

  if (!/^wa_support_[a-f0-9]{32}$/.test(ticketId) || !['approve_suspension', 'lift_freeze'].includes(decision)) {
    throw Object.assign(
      new Error('A valid safety ticket and decision (approve_suspension or lift_freeze) are required.'),
      { code: 'invalid-argument' },
    );
  }

  const ticketRef = db.collection('supportTickets').doc(ticketId);
  const nowMs = Date.now();

  const txResult = await db.runTransaction(async (transaction) => {
    const ticketSnap = await transaction.get(ticketRef);
    if (!ticketSnap.exists) return { code: 'not-found' };
    const ticket = ticketSnap.data() || {};
    const metadata = ticket.metadata && typeof ticket.metadata === 'object' ? ticket.metadata : {};
    const reportedRole = String(ticket.reportedRole || metadata.reportedRole || '').trim().toLowerCase();
    const reportedUid = String(ticket.reportedUid || metadata.reportedUid || '').trim();
    const reportedIdentityId = String(ticket.reportedIdentityId || metadata.reportedIdentityId || '').trim();
    const caseReference = String(ticket.caseReference || `CASE-${ticketId.slice(-6).toUpperCase()}`).trim();
    const requestId = String(ticket.requestId || '').trim();

    const conversationRef = ticket.identityId ? db.collection('whatsappConversations').doc(String(ticket.identityId)) : null;
    const convSnap = conversationRef ? await transaction.get(conversationRef) : null;

    const nowTs = admin.firestore.FieldValue.serverTimestamp();
    const outcome = decision === 'approve_suspension' ? 'suspension_approved' : 'freeze_lifted';
    const nextMetadata = {
      ...metadata,
      pendingAdminSuspension: false,
      moderationOutcome: outcome,
      freezeApplied: decision === 'approve_suspension',
      reviewedBy: adminUid,
      reviewedAtMs: nowMs,
      ...(adminNotes ? { adminNotes } : {}),
    };

    transaction.set(ticketRef, {
      status: 'resolved',
      pendingAdminSuspension: false,
      moderationOutcome: outcome,
      freezeApplied: decision === 'approve_suspension',
      reviewedBy: adminUid,
      reviewedAtMs: nowMs,
      ...(adminNotes ? { adminNotes } : {}),
      metadata: nextMetadata,
      closedAtMs: nowMs,
      updatedAt: nowTs,
    }, { merge: true });

    if (conversationRef && convSnap?.exists) {
      transaction.set(conversationRef, {
        humanHandoff: false,
        currentMode: 'assistant',
        activeSupportTicketId: null,
        updatedAt: nowTs,
      }, { merge: true });
    }

    if (reportedUid && !reportedUid.startsWith('guest_')) {
      const userRef = db.collection('users').doc(reportedUid);
      if (decision === 'approve_suspension') {
        transaction.set(userRef, {
          suspended: true,
          adminStatus: 'suspended',
          suspendedAtMs: nowMs,
          suspendedBy: adminUid,
          suspensionReason: String(ticket.incidentType || metadata.incidentType || 'safety_case'),
          suspensionCaseId: caseReference,
          ...(adminNotes ? { suspensionNotes: adminNotes } : {}),
          matchingFrozen: reportedRole === 'helper',
          dispatchPaused: reportedRole === 'helper',
          ...(reportedRole === 'helper' ? { onlineStatus: 'offline', locationSharingEnabled: false } : {}),
          bookingFrozen: reportedRole !== 'helper',
          updatedAt: nowTs,
        }, { merge: true });
      } else {
        transaction.set(userRef, {
          matchingFrozen: false,
          dispatchPaused: false,
          bookingFrozen: false,
          suspended: false,
          adminStatus: 'active',
          suspensionReason: null,
          suspensionCaseId: null,
          suspendedAtMs: null,
          suspendedBy: null,
          suspensionNotes: null,
          freezeCaseId: null,
          freezeTicketId: null,
          freezeReason: null,
          freezeClearedAtMs: nowMs,
          freezeClearedBy: adminUid,
          updatedAt: nowTs,
        }, { merge: true });
      }
    }

    if (reportedIdentityId) {
      const idRef = db.collection('whatsappIdentities').doc(reportedIdentityId);
      if (decision === 'approve_suspension') {
        transaction.set(idRef, {
          suspended: true,
          bookingFrozen: reportedRole !== 'helper',
          freezeCaseId: caseReference,
          updatedAt: nowTs,
        }, { merge: true });
      } else {
        transaction.set(idRef, {
          suspended: false,
          bookingFrozen: false,
          freezeCaseId: null,
          freezeTicketId: null,
          freezeClearedAtMs: nowMs,
          updatedAt: nowTs,
        }, { merge: true });
      }
    }

    transaction.create(db.collection('auditEvents').doc(`audit_${stableId(`safety-review:${ticketId}:${decision}:${nowMs}`)}`), {
      eventType: `safety_case_${outcome}`,
      ticketId,
      caseReference,
      reportedRole,
      reportedUid,
      reportedIdentityId,
      actorUid: adminUid,
      adminNotes,
      createdAtMs: nowMs,
      createdAt: nowTs,
    });

    return {
      code: 'reviewed',
      ticketId,
      caseReference,
      decision,
      outcome,
      reportedRole,
      reportedUid,
      reportedIdentityId,
      requestId,
      incidentType: String(ticket.incidentType || metadata.incidentType || 'safety_case'),
    };
  });

  if (txResult.code === 'not-found') {
    throw Object.assign(new Error('Support ticket not found.'), { code: 'not-found' });
  }

  if (txResult.reportedRole === 'helper' && txResult.reportedUid && typeof onHelperFreezeUpdated === 'function') {
    await onHelperFreezeUpdated(txResult.reportedUid).catch(() => null);
  }

  let participantNotified = false;
  if (notifyParticipant && (txResult.reportedUid || txResult.reportedIdentityId)) {
    const isSuspended = decision === 'approve_suspension';
    const noticeText = isSuspended
      ? `Safety Case Update (Ref: ${txResult.caseReference}): Following our Safety Team review, your Uncedo account remains suspended.${adminNotes ? ` Note: ${adminNotes}` : ''}`
      : `Safety Case Update (Ref: ${txResult.caseReference}): Our Safety Team has completed the review and lifted the temporary pause on your Uncedo account. You may resume using Uncedo normally.`;

    if (txResult.reportedUid && !txResult.reportedUid.startsWith('guest_') && typeof createUserNotificationOnce === 'function') {
      await createUserNotificationOnce({
        notificationId: `safety_review_${ticketId}_${txResult.outcome}`,
        userId: txResult.reportedUid,
        title: isSuspended ? `Account suspended (${txResult.caseReference})` : `Account pause lifted (${txResult.caseReference})`,
        message: noticeText,
        type: 'safety_case_resolution',
        requestId: txResult.requestId,
        targetPath: txResult.reportedRole === 'helper' ? '/provider/support' : '/customer/support',
        metadata: { ticketId, caseReference: txResult.caseReference, outcome: txResult.outcome },
      }).catch(() => null);
      participantNotified = true;
    }

    if (txResult.reportedIdentityId && typeof sendParticipantNotice === 'function') {
      const sentWa = await sendParticipantNotice({
        identityId: txResult.reportedIdentityId,
        requestId: txResult.requestId,
        ticketId,
        caseReference: txResult.caseReference,
        caseSubject: isSuspended ? 'Account Suspension Notice' : 'Account Pause Lifted',
        statusSummary: isSuspended ? 'Suspension approved after Safety review' : 'Temporary pause lifted — account active',
        noticeText,
      }).catch(() => false);
      if (sentWa) participantNotified = true;
    }
  }

  return {
    ...txResult,
    participantNotified,
  };
}

module.exports = {
  executeReviewWhatsAppSafetyCase,
  executeSendAdminDirectWhatsAppMessage,
  parseAndValidateAdminAttachment,
  resolveTargetWhatsAppIdentity,
  selectTemplateForAdminOutbound,
};
