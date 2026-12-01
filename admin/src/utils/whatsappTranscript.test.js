import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMemoryTurnsAsMessages,
  buildWhatsAppThreadSummaries,
  mergeWhatsAppTranscript,
  normalizeWhatsAppMessageRecord,
} from './whatsappTranscript.js';

test('normalizeWhatsAppMessageRecord separates inbound user messages from outbound system responses', () => {
  const inbound = normalizeWhatsAppMessageRecord({
    id: 'wamid.in1',
    direction: 'inbound',
    type: 'text',
    text: 'I need a plumber today',
    status: 'received',
    createdAtMs: 1700000001000,
    profileName: 'Thabo',
  });

  assert.equal(inbound.direction, 'inbound');
  assert.equal(inbound.senderCategory, 'user');
  assert.equal(inbound.text, 'I need a plumber today');
  assert.equal(inbound.createdAtMs, 1700000001000);

  const outbound = normalizeWhatsAppMessageRecord({
    id: 'outbound_1',
    direction: 'outbound',
    type: 'interactive',
    interactiveType: 'list',
    text: 'Please choose your plumbing option below.',
    status: 'delivered',
    requestId: 'req-123',
    createdAtMs: 1700000005000,
  });

  assert.equal(outbound.direction, 'outbound');
  assert.equal(outbound.senderCategory, 'system');
  assert.equal(outbound.status, 'delivered');
  assert.equal(outbound.requestId, 'req-123');

  const support = normalizeWhatsAppMessageRecord({
    id: 'support_1',
    direction: 'outbound',
    type: 'human_support_reply',
    text: 'Hi Thabo, an agent is checking this now.',
    ticketId: 'wa_support_abc',
    createdAtMs: 1700000009000,
  });

  assert.equal(support.senderCategory, 'support');
  assert.equal(support.ticketId, 'wa_support_abc');
});

test('mergeWhatsAppTranscript merges live docs and conversation memory without duplicating matching turns', () => {
  const messageDocs = [
    {
      id: 'wamid.100',
      eventId: 'wamid.100',
      direction: 'inbound',
      text: 'Hello, can you check my booking?',
      createdAtMs: 1700000100000,
    },
    {
      id: 'out.101',
      eventId: 'out.101',
      sourceEventId: 'wamid.100',
      direction: 'outbound',
      text: 'Your booking is scheduled for 14:00 today.',
      status: 'read',
      createdAtMs: 1700000104000,
    },
  ];

  const conversation = {
    identityId: 'id-1',
    conversationSummary: {
      olderTurns: [
        { role: 'user', text: 'First greeting from earlier', timestampMs: 1699999000000 },
      ],
    },
    recentHistory: [
      {
        role: 'user',
        text: 'Hello, can you check my booking?',
        timestampMs: 1700000100000,
        eventId: 'wamid.100',
      },
      {
        role: 'assistant',
        text: 'Your booking is scheduled for 14:00 today.',
        timestampMs: 1700000104500,
      },
    ],
  };

  const merged = mergeWhatsAppTranscript({ messageDocs, conversation });
  assert.equal(merged.length, 3);
  assert.equal(merged[0].text, 'First greeting from earlier');
  assert.equal(merged[0].fromMemory, true);
  assert.equal(merged[1].id, 'wamid.100');
  assert.equal(merged[2].id, 'out.101');
  assert.equal(merged[2].status, 'read');
});

test('buildMemoryTurnsAsMessages maps olderTurns and recentHistory into ordered turns', () => {
  const items = buildMemoryTurnsAsMessages({
    id: 'id-2',
    recentHistory: [
      { role: 'user', text: 'Hi', timestampMs: 2000 },
      { role: 'assistant', text: 'Welcome to Uncedo!', timestampMs: 4000 },
    ],
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].direction, 'inbound');
  assert.equal(items[1].direction, 'outbound');
});

test('buildWhatsAppThreadSummaries associates helpers, non-guest customers, and WhatsApp guests cleanly', () => {
  const threads = buildWhatsAppThreadSummaries({
    helpers: [
      {
        uid: 'helper-1',
        fullName: 'Sipho Nkosi',
        identityId: 'id-helper',
        whatsappPhoneNumber: '+27821112222',
        whatsappLinked: true,
      },
    ],
    customers: [
      {
        uid: 'cust-1',
        fullName: 'Lerato Mokoena',
        isGuest: false,
        identityId: 'id-cust',
        whatsappPhoneNumber: '+27823334444',
        whatsappLinked: true,
      },
      {
        uid: 'guest_id-guest',
        fullName: 'Nomsa Guest',
        isGuest: true,
        identityId: 'id-guest',
        whatsappPhoneNumber: '+27825556666',
      },
    ],
    whatsappIdentities: [
      { id: 'id-helper', linkedFirebaseUid: 'helper-1', role: 'helper', waId: '27821112222', lastSeenAtMs: 5000 },
      { id: 'id-cust', linkedFirebaseUid: 'cust-1', role: 'customer', waId: '27823334444', lastSeenAtMs: 9000 },
      { id: 'id-guest', guestPrincipalId: 'guest_id-guest', waId: '27825556666', lastSeenAtMs: 7000 },
    ],
    whatsappConversations: [
      {
        id: 'id-cust',
        identityId: 'id-cust',
        lastMessageAtMs: 9500,
        recentHistory: [{ role: 'assistant', text: 'Booking confirmed!', timestampMs: 9500 }],
      },
      {
        id: 'id-helper',
        identityId: 'id-helper',
        lastMessageAtMs: 6000,
        recentHistory: [{ role: 'user', text: 'Going online now', timestampMs: 6000 }],
      },
    ],
    recentMessages: [
      { id: 'm1', identityId: 'id-guest', direction: 'inbound', text: 'How much for laundry?', createdAtMs: 7500 },
    ],
  });

  assert.equal(threads.length, 3);
  assert.equal(threads[0].identityId, 'id-cust');
  assert.equal(threads[0].participantRole, 'customer');
  assert.equal(threads[0].isGuest, false);
  assert.equal(threads[0].messagesPath, '/customers/cust-1/messages');
  assert.equal(threads[0].lastMessagePreview, 'Booking confirmed!');

  assert.equal(threads[1].identityId, 'id-guest');
  assert.equal(threads[1].isGuest, true);
  assert.equal(threads[1].messagesPath, '/customers/guest_id-guest/messages');
  assert.equal(threads[1].lastMessagePreview, 'How much for laundry?');

  assert.equal(threads[2].identityId, 'id-helper');
  assert.equal(threads[2].participantRole, 'helper');
  assert.equal(threads[2].messagesPath, '/helpers/helper-1/messages');
  assert.equal(threads[2].lastMessagePreview, 'Going online now');
});
