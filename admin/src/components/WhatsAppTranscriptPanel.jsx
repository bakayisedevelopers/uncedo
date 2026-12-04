import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUpRight, History, MessageSquare, Paperclip, Search, Send, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  ADMIN_ATTACHMENT_ACCEPT,
  createClientReplyId,
  fetchOlderWhatsAppConversationHistory,
  fileToAdminAttachmentPayload,
  sendAdminDirectWhatsAppMessage,
  subscribeToParticipantWhatsAppConversation,
} from '../services/adminService';
import {
  formatCount,
  formatDateTime,
  formatRelativeTime,
  formatShortDate,
} from '../utils/adminFormat';
import { mergeWhatsAppTranscript } from '../utils/whatsappTranscript';

const DIRECTION_TABS = [
  { id: 'all', label: 'All messages' },
  { id: 'inbound', label: 'User messages' },
  { id: 'outbound', label: 'System responses' },
];

function formatSenderLabel(message, participantLabel) {
  if (message.direction === 'inbound') {
    return participantLabel || message.profileName || 'WhatsApp user';
  }
  if (message.senderCategory === 'support') return 'Support agent';
  if (message.senderCategory === 'relay') return 'Job relay';
  if (message.senderCategory === 'template') return 'System notification';
  return 'Uncedo system';
}

function formatMessageTypeLabel(message) {
  if (message.templateName) return `Template · ${message.templateName}`;
  if (message.interactiveType) return `Interactive · ${message.interactiveType.replace(/_/g, ' ')}`;
  if (message.type === 'human_support_reply') return 'Support reply';
  if (message.type && message.type !== 'text') return message.type.replace(/_/g, ' ');
  return 'Text';
}

function formatDeliveryLabel(status = '') {
  const normalized = String(status || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'received') return 'Received';
  if (normalized === 'sending') return 'Sending';
  if (normalized === 'sent') return 'Sent';
  if (normalized === 'delivered') return 'Delivered';
  if (normalized === 'read') return 'Read';
  if (normalized === 'failed' || normalized === 'outcome_unknown') return normalized.replace(/_/g, ' ');
  return normalized.replace(/_/g, ' ');
}

function deliveryStatusClass(status = '') {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'delivered' || normalized === 'read') return 'text-emerald-400';
  if (normalized === 'sent' || normalized === 'received') return 'text-slate-300';
  if (normalized === 'sending') return 'text-amber-300';
  if (normalized === 'failed' || normalized === 'outcome_unknown') return 'text-rose-400';
  return 'text-slate-400';
}

function formatTimeOnly(timestampMs) {
  if (!timestampMs) return 'Time unknown';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return 'Time unknown';
  return date.toLocaleTimeString('en-ZA', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function isSameCalendarDay(aMs, bMs) {
  if (!aMs || !bMs) return false;
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate()
  );
}

export default function WhatsAppTranscriptPanel({
  identityId = '',
  guestPrincipalId = '',
  participantUid = '',
  participantName = 'WhatsApp user',
  participantRole = 'customer',
  isGuest = false,
  whatsappPhoneNumber = '',
  profilePath = '',
  dedicatedMessagesPath = '',
  emptyTitle = 'No WhatsApp conversation available',
  emptyDescription = 'Messages between this user and the Uncedo system will appear here automatically once they message on WhatsApp.',
}) {
  const [liveState, setLiveState] = useState({
    conversation: null,
    messages: [],
    rawMessageCount: 0,
  });
  const [olderMessages, setOlderMessages] = useState([]);
  const [historyCursor, setHistoryCursor] = useState('');
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [directionFilter, setDirectionFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [draftText, setDraftText] = useState('');
  const [attachment, setAttachment] = useState(null);
  const [templateKind, setTemplateKind] = useState('auto');
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendNotice, setSendNotice] = useState('');
  const scrollContainerRef = useRef(null);
  const fileInputRef = useRef(null);
  const lastBottomIdRef = useRef('');

  useEffect(() => {
    setOlderMessages([]);
    setHistoryCursor('');
    setHistoryHasMore(false);
    setErrorMessage('');
    setDraftText('');
    setAttachment(null);
    setTemplateKind('auto');
    setSendError('');
    setSendNotice('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    lastBottomIdRef.current = '';

    const hasIdentifier = Boolean(identityId || guestPrincipalId || participantUid);
    if (!hasIdentifier) {
      setLiveState({ conversation: null, messages: [], rawMessageCount: 0 });
      setIsLoading(false);
      return undefined;
    }

    let active = true;
    let unsubscribe = () => {};
    setIsLoading(true);

    subscribeToParticipantWhatsAppConversation(
      { identityId, guestPrincipalId, participantUid },
      (nextState) => {
        if (!active) return;
        setLiveState(nextState);
        setIsLoading(false);
      },
      (error) => {
        if (!active) return;
        setErrorMessage(error?.message || 'Unable to load WhatsApp messages.');
        setIsLoading(false);
      },
    )
      .then((cleanup) => {
        if (active) {
          unsubscribe = typeof cleanup === 'function' ? cleanup : () => {};
        } else if (typeof cleanup === 'function') {
          cleanup();
        }
      })
      .catch((error) => {
        if (!active) return;
        setErrorMessage(error?.message || 'Unable to subscribe to WhatsApp messages.');
        setIsLoading(false);
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [guestPrincipalId, identityId, participantUid]);

  const combinedMessages = useMemo(
    () => mergeWhatsAppTranscript({
      messageDocs: liveState.messages,
      extraMessages: olderMessages,
      conversation: liveState.conversation,
    }),
    [liveState.conversation, liveState.messages, olderMessages],
  );

  const visibleMessages = useMemo(() => {
    const normalizedSearch = String(searchQuery || '').trim().toLowerCase();
    return combinedMessages.filter((item) => {
      if (directionFilter === 'inbound' && item.direction !== 'inbound') return false;
      if (directionFilter === 'outbound' && item.direction !== 'outbound') return false;
      if (!normalizedSearch) return true;
      return [
        item.text,
        item.templateName,
        item.requestId,
        item.ticketId,
        item.type,
        item.status,
      ].some((value) => String(value || '').toLowerCase().includes(normalizedSearch));
    });
  }, [combinedMessages, directionFilter, searchQuery]);

  const counts = useMemo(() => {
    let inbound = 0;
    let outbound = 0;
    combinedMessages.forEach((msg) => {
      if (msg.direction === 'inbound') inbound += 1;
      else outbound += 1;
    });
    return {
      total: combinedMessages.length,
      inbound,
      outbound,
    };
  }, [combinedMessages]);

  useEffect(() => {
    const latest = visibleMessages[visibleMessages.length - 1];
    if (!latest || latest.id === lastBottomIdRef.current) return;
    lastBottomIdRef.current = latest.id;
    const container = scrollContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [visibleMessages]);

  const canQueryPagedHistory = /^[a-f0-9]{64}$/.test(String(identityId || '').trim());

  const handleLoadOlderHistory = async () => {
    if (!canQueryPagedHistory || isLoadingOlder) return;
    setIsLoadingOlder(true);
    setErrorMessage('');
    try {
      const payload = await fetchOlderWhatsAppConversationHistory({
        identityId,
        cursor: historyCursor,
        pageSize: 60,
      });
      setOlderMessages((current) => [...(payload.messages || []), ...current]);
      setHistoryCursor(String(payload.nextCursor || ''));
      setHistoryHasMore(payload.hasMore === true);
    } catch (error) {
      setErrorMessage(error?.message || 'Unable to load earlier WhatsApp history.');
    } finally {
      setIsLoadingOlder(false);
    }
  };

  const scrollToLatest = () => {
    const container = scrollContainerRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    }
  };

  const handleAttachmentSelected = async (event) => {
    const file = event.target?.files?.[0];
    if (!file) return;
    setSendError('');
    setSendNotice('');
    try {
      const payload = await fileToAdminAttachmentPayload(file);
      setAttachment(payload);
      if (templateKind === 'case_notice') {
        setTemplateKind('auto');
      }
    } catch (error) {
      setAttachment(null);
      setSendError(error?.message || 'Unable to attach the selected file.');
    } finally {
      if (event.target) event.target.value = '';
    }
  };

  const clearAttachment = () => {
    setAttachment(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSendDirectMessage = async (event) => {
    if (event?.preventDefault) event.preventDefault();
    const text = draftText.trim();
    if (!text || isSending) return;
    if (!identityId && !participantUid && !guestPrincipalId) return;

    setIsSending(true);
    setSendError('');
    setSendNotice('');
    try {
      const result = await sendAdminDirectWhatsAppMessage({
        identityId,
        targetUid: !isGuest ? participantUid : '',
        guestPrincipalId: isGuest ? (guestPrincipalId || participantUid) : '',
        ticketId: activeTicketId,
        requestId: activeRequestId,
        replyId: createClientReplyId('adm'),
        text,
        attachment,
        templateKind: attachment && templateKind === 'case_notice' ? 'auto' : templateKind,
        caseSubject: participantRole === 'helper' ? 'Helper Account & Support Update' : 'Account & Support Update',
      });
      setDraftText('');
      clearAttachment();
      if (result?.deliveryMode === 'template') {
        setSendNotice(`WhatsApp template sent${result.templateName ? ` (${result.templateName})` : ''}.`);
      } else if (result?.deliveryMode === 'media') {
        setSendNotice('WhatsApp message with attachment sent.');
      } else {
        setSendNotice('WhatsApp message sent.');
      }
    } catch (error) {
      setSendError(error?.message || 'Unable to send WhatsApp message.');
    } finally {
      setIsSending(false);
    }
  };

  const conversation = liveState.conversation;
  const currentMode = String(conversation?.currentMode || '').trim();
  const currentIntent = String(conversation?.currentIntent || '').trim();
  const activeRequestId = String(conversation?.activeServiceRequestId || '').trim();
  const activeTicketId = String(conversation?.activeSupportTicketId || '').trim();
  const serviceWindowExpiresMs = Number(conversation?.customerServiceWindowExpiresAtMs || 0) || 0;
  const serviceWindowOpen = serviceWindowExpiresMs > Date.now();
  const lastActivityMs = Math.max(
    Number(conversation?.lastMessageAtMs || 0) || 0,
    Number(conversation?.lastInboundMessageAtMs || 0) || 0,
    combinedMessages[combinedMessages.length - 1]?.createdAtMs || 0,
  );

  const roleDescriptor = participantRole === 'helper'
    ? 'Helper WhatsApp thread'
    : isGuest
      ? 'WhatsApp guest customer'
      : 'Non-guest customer WhatsApp';

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-ink-800/75">
      {/* Header Metadata & Links */}
      <div className="flex flex-col gap-3 border-b border-white/10 px-5 py-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className={
              participantRole === 'helper'
                ? 'font-semibold text-teal-300'
                : isGuest
                  ? 'font-semibold text-amber-300'
                  : 'font-semibold text-emerald-400'
            }
            >
              {roleDescriptor}
            </span>
            {whatsappPhoneNumber ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-mono text-white tabular-nums">{whatsappPhoneNumber}</span>
              </>
            ) : null}
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className={serviceWindowOpen ? 'text-emerald-400' : 'text-slate-400'}>
              {serviceWindowOpen ? '24h window open' : '24h window closed / template only'}
            </span>
          </div>

          <h2 className="truncate text-lg font-semibold text-white">{participantName}</h2>

          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 tabular-nums">
            <span>
              <span className="font-mono text-slate-200">{formatCount(counts.inbound)}</span> inbound
              {' · '}
              <span className="font-mono text-teal-300">{formatCount(counts.outbound)}</span> system responses
            </span>
            {currentMode ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Mode: {currentMode.replace(/_/g, ' ')}</span>
              </>
            ) : null}
            {currentIntent ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Intent: {currentIntent.replace(/_/g, ' ')}</span>
              </>
            ) : null}
            {lastActivityMs ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Last activity {formatRelativeTime(lastActivityMs)}</span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {profilePath ? (
            <Link
              to={profilePath}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/10"
            >
              View profile
              <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
            </Link>
          ) : null}
          {dedicatedMessagesPath ? (
            <Link
              to={dedicatedMessagesPath}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/10"
            >
              Full page
              <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
            </Link>
          ) : null}
          {activeTicketId ? (
            <Link
              to="/support"
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-teal-400/25 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-200 transition hover:bg-teal-500/20"
            >
              Support ticket
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          ) : null}
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 border-b border-white/10 bg-ink-900/40 px-5 py-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1 self-start rounded-xl border border-white/10 bg-ink-900/80 p-1">
          {DIRECTION_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setDirectionFilter(tab.id)}
              className={`min-h-[34px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                directionFilter === tab.id
                  ? 'bg-white/15 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="relative min-w-[220px] flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search transcript text"
              className="min-h-[36px] w-full rounded-xl border border-white/10 bg-ink-900/80 py-1.5 pl-9 pr-3 text-xs text-white outline-none placeholder:text-slate-500 focus:border-brand"
            />
          </label>

          {canQueryPagedHistory ? (
            <button
              type="button"
              disabled={isLoadingOlder || (olderMessages.length > 0 && !historyHasMore)}
              onClick={handleLoadOlderHistory}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-50"
            >
              <History className="h-3.5 w-3.5 text-slate-400" />
              {isLoadingOlder
                ? 'Loading…'
                : olderMessages.length > 0 && !historyHasMore
                  ? 'Full history loaded'
                  : olderMessages.length > 0
                    ? 'Load earlier history'
                    : 'Load archive history'}
            </button>
          ) : null}

          {visibleMessages.length > 4 ? (
            <button
              type="button"
              onClick={scrollToLatest}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              Latest
            </button>
          ) : null}
        </div>
      </div>

      {errorMessage ? (
        <div role="alert" className="border-b border-rose-500/25 bg-rose-500/10 px-5 py-3 text-xs text-rose-200">
          {errorMessage}
        </div>
      ) : null}

      {/* Conversation Timeline */}
      <div
        ref={scrollContainerRef}
        className="max-h-[66vh] min-h-[420px] space-y-4 overflow-y-auto px-5 py-5"
      >
        {isLoading ? (
          <div className="space-y-4" aria-busy="true" aria-label="Loading conversation transcript">
            <div className="h-20 w-3/4 animate-pulse rounded-2xl border border-white/10 bg-ink-900/60" />
            <div className="ml-auto h-24 w-3/4 animate-pulse rounded-2xl border border-white/10 bg-ink-900/60" />
            <div className="h-16 w-2/3 animate-pulse rounded-2xl border border-white/10 bg-ink-900/60" />
          </div>
        ) : visibleMessages.length ? (
          visibleMessages.map((message, index) => {
            const previous = visibleMessages[index - 1];
            const showDateHeader = message.createdAtMs && (!previous || !isSameCalendarDay(previous.createdAtMs, message.createdAtMs));
            const isInbound = message.direction === 'inbound';
            const isFailed = message.status === 'failed' || Boolean(message.errorMessage);
            const deliveryLabel = formatDeliveryLabel(message.status);

            const bubbleSurfaceClass = isInbound
              ? 'border-white/10 bg-ink-900/90 text-slate-100'
              : isFailed
                ? 'ml-auto border-rose-400/30 bg-rose-500/10 text-rose-50'
                : message.senderCategory === 'support'
                  ? 'ml-auto border-sky-400/25 bg-sky-500/10 text-slate-50'
                  : message.senderCategory === 'template'
                    ? 'ml-auto border-white/15 bg-white/[0.06] text-slate-100'
                    : 'ml-auto border-brand/30 bg-brand/15 text-white';

            return (
              <div key={message.id}>
                {showDateHeader ? (
                  <div className="my-3 flex items-center gap-3">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {formatShortDate(message.createdAtMs)}
                    </span>
                    <div className="h-px flex-1 bg-white/10" />
                  </div>
                ) : null}

                <div className={`max-w-[85%] rounded-2xl border px-4 py-3 ${bubbleSurfaceClass}`}>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className={`font-semibold ${isInbound ? 'text-white' : isFailed ? 'text-rose-300' : 'text-teal-200'}`}>
                        {formatSenderLabel(message, participantName)}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-slate-400">{formatMessageTypeLabel(message)}</span>
                      {deliveryLabel && !isInbound ? (
                        <>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className={deliveryStatusClass(message.status)}>{deliveryLabel}</span>
                        </>
                      ) : null}
                      {message.fromMemory ? (
                        <>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className="text-slate-500">Memory turn</span>
                        </>
                      ) : null}
                    </div>

                    <span
                      className="font-mono text-[11px] text-slate-400 tabular-nums"
                      title={message.createdAtMs ? formatDateTime(message.createdAtMs) : undefined}
                    >
                      {formatTimeOnly(message.createdAtMs)}
                    </span>
                  </div>

                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">
                    {message.text}
                  </p>

                  {(message.media?.filename || message.requestId || message.ticketId || message.errorMessage) ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/8 pt-2 text-[11px] text-slate-400">
                      {message.media?.filename ? (
                        <span>
                          Attachment: {message.media.filename}
                          {message.media.mimeType ? ` (${message.media.mimeType})` : ''}
                        </span>
                      ) : null}
                      {message.requestId ? (
                        <span className="font-mono tabular-nums">Request {message.requestId}</span>
                      ) : null}
                      {message.ticketId ? (
                        <Link to="/support" className="font-mono text-teal-300 hover:underline">
                          Ticket {message.ticketId}
                        </Link>
                      ) : null}
                      {message.errorMessage ? (
                        <span className="text-rose-300">
                          Failure{message.failureStage ? ` (${message.failureStage})` : ''}: {message.errorMessage}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })
        ) : (
          <div className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-dashed border-white/15 bg-ink-900/40 px-6 py-12 text-center">
            <MessageSquare className="h-7 w-7 text-slate-500" />
            <p className="mt-3 text-sm font-semibold text-white">
              {(searchQuery || directionFilter !== 'all') ? 'No messages match this filter' : emptyTitle}
            </p>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-400">
              {(searchQuery || directionFilter !== 'all')
                ? 'Clear the search box or switch back to all messages to view the full conversation.'
                : emptyDescription}
            </p>
            {(searchQuery || directionFilter !== 'all') ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setDirectionFilter('all');
                }}
                className="mt-4 inline-flex min-h-[36px] items-center rounded-xl border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
              >
                Reset transcript filter
              </button>
            ) : null}
          </div>
        )}
      </div>

      {/* Direct Two-Way WhatsApp Composer */}
      {(identityId || participantUid || guestPrincipalId) ? (
        <form
          onSubmit={handleSendDirectMessage}
          className="border-t border-white/10 bg-ink-900/65 px-5 py-4"
        >
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-white">Send WhatsApp message</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className={serviceWindowOpen ? 'text-emerald-400' : 'text-amber-300'}>
                {serviceWindowOpen
                  ? '24h window open · direct text & media enabled'
                  : 'Outside 24h window · sends via approved Utility template'}
              </span>
            </div>

            {!serviceWindowOpen ? (
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <span>Template:</span>
                <select
                  aria-label="Outreach template"
                  value={attachment && templateKind === 'case_notice' ? 'auto' : templateKind}
                  onChange={(event) => setTemplateKind(event.target.value)}
                  disabled={isSending}
                  className="rounded-lg border border-white/15 bg-ink-900 px-2.5 py-1 text-xs text-white outline-none focus:border-brand"
                >
                  <option value="auto">Generic admin message (text / media)</option>
                  <option value="case_notice" disabled={Boolean(attachment)}>
                    Case notice (text only)
                  </option>
                </select>
              </label>
            ) : null}
          </div>

          {attachment ? (
            <div className="mb-2.5 inline-flex max-w-full items-center gap-2 rounded-xl border border-teal-400/25 bg-teal-500/10 px-3 py-1.5 text-xs text-teal-100">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-teal-300" />
              <span className="truncate font-medium">{attachment.filename}</span>
              <span className="shrink-0 font-mono text-[11px] text-teal-300">
                {attachment.size >= 1024 * 1024
                  ? `${(attachment.size / (1024 * 1024)).toFixed(1)} MB`
                  : `${Math.max(1, Math.round(attachment.size / 1024))} KB`}
              </span>
              <button
                type="button"
                onClick={clearAttachment}
                aria-label="Remove attachment"
                className="rounded p-0.5 text-teal-200 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {sendError ? (
            <p role="alert" className="mb-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {sendError}
            </p>
          ) : null}
          {sendNotice ? (
            <p role="status" className="mb-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              {sendNotice}
            </p>
          ) : null}

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept={ADMIN_ATTACHMENT_ACCEPT}
              onChange={handleAttachmentSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isSending}
              title="Attach JPG, PNG, WEBP, PDF, TXT, DOC, or DOCX"
              aria-label="Attach file"
              className="inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-50"
            >
              <Paperclip className="h-4 w-4 text-teal-300" />
              <span className="hidden sm:inline">Attach</span>
            </button>

            <textarea
              value={draftText}
              onChange={(event) => {
                setDraftText(event.target.value);
                if (sendError) setSendError('');
                if (sendNotice) setSendNotice('');
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  handleSendDirectMessage(event);
                }
              }}
              rows={2}
              maxLength={3500}
              disabled={isSending}
              placeholder={`Message ${participantName} on WhatsApp…`}
              className="min-w-0 flex-1 resize-y rounded-xl border border-white/15 bg-ink-900 px-3.5 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-brand disabled:opacity-60"
            />

            <button
              type="submit"
              disabled={isSending || !draftText.trim()}
              className="inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-dark disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              <span>{isSending ? 'Sending…' : 'Send'}</span>
            </button>
          </div>
        </form>
      ) : null}

      {/* Footer Context Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-ink-900/50 px-5 py-3 text-xs text-slate-400 tabular-nums">
        <span>
          Live Firestore stream
          {identityId ? ` · Identity ${identityId.slice(0, 12)}…` : ''}
          {activeRequestId ? ` · Active request ${activeRequestId}` : ''}
        </span>
        <span className="font-mono">
          Showing {formatCount(visibleMessages.length)} of {formatCount(combinedMessages.length)} message{combinedMessages.length === 1 ? '' : 's'}
        </span>
      </div>
    </div>
  );
}
