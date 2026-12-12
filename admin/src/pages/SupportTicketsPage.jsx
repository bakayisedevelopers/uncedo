import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Headphones,
  Paperclip,
  RotateCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  X,
} from 'lucide-react';
import { getFirebaseClients } from '../firebase/config';
import {
  ADMIN_ATTACHMENT_ACCEPT,
  createClientReplyId,
  fileToAdminAttachmentPayload,
  getWhatsAppSupportMediaUrl,
  reviewWhatsAppSafetyCase,
  sendAdminDirectWhatsAppMessage,
} from '../services/adminService';

const TICKET_STATES = ['open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'];

const CATEGORY_TABS = [
  { id: 'all', label: 'All' },
  { id: 'safety_incident', label: 'Safety' },
  { id: 'payment_discrepancy', label: 'Payments' },
  { id: 'bug_report', label: 'Bugs' },
  { id: 'booking_blocker', label: 'Blockers' },
  { id: 'general_support', label: 'General' },
];

const CATEGORY_META = {
  safety_incident: { label: 'Safety', badgeClass: 'border-rose-400/30 bg-rose-500/15 text-rose-200' },
  payment_discrepancy: { label: 'Payment', badgeClass: 'border-amber-400/30 bg-amber-500/15 text-amber-200' },
  bug_report: { label: 'Bug report', badgeClass: 'border-violet-400/30 bg-violet-500/15 text-violet-200' },
  booking_blocker: { label: 'Blocker', badgeClass: 'border-sky-400/30 bg-sky-500/15 text-sky-200' },
  general_support: { label: 'Support', badgeClass: 'border-white/15 bg-white/10 text-ink-200' },
};

const PRIORITY_META = {
  urgent: 'border-rose-400/40 bg-rose-500/20 text-rose-200',
  high: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
};

function normalizeCategory(ticket = {}) {
  const raw = String(ticket?.category || 'general_support').trim().toLowerCase();
  return CATEGORY_META[raw] ? raw : 'general_support';
}

function normalizePriority(ticket = {}) {
  return String(ticket?.priority || 'normal').trim().toLowerCase();
}

function resolveSafetyMeta(selected, ticketDetails) {
  const baseMeta = {
    ...(selected?.metadata && typeof selected.metadata === 'object' ? selected.metadata : {}),
    ...(ticketDetails?.metadata && typeof ticketDetails.metadata === 'object' ? ticketDetails.metadata : {}),
  };
  return {
    caseReference: String(ticketDetails?.caseReference || selected?.caseReference || '').trim(),
    reportedRole: String(baseMeta.reportedRole || selected?.reportedRole || '').trim().toLowerCase(),
    reportedUid: String(baseMeta.reportedUid || selected?.reportedUid || '').trim(),
    reportedIdentityId: String(baseMeta.reportedIdentityId || selected?.reportedIdentityId || '').trim(),
    incidentType: String(baseMeta.incidentType || selected?.incidentType || '').trim(),
    pendingAdminSuspension: baseMeta.pendingAdminSuspension === true || selected?.pendingAdminSuspension === true,
    freezeApplied: baseMeta.freezeApplied === true || selected?.freezeApplied === true,
    moderationOutcome: String(baseMeta.moderationOutcome || selected?.moderationOutcome || '').trim().toLowerCase(),
    adminNotes: String(baseMeta.adminNotes || selected?.adminNotes || '').trim(),
    reviewedBy: String(baseMeta.reviewedBy || selected?.reviewedBy || '').trim(),
    reviewedAtMs: Number(baseMeta.reviewedAtMs || selected?.reviewedAtMs || 0) || 0,
  };
}

function canDownloadMedia(message) {
  if (!message?.media) return false;
  if (message.media.assetId) return true;
  return Boolean(message.media.storagePath && String(message.id || '').startsWith('admin_'));
}

export default function SupportTicketsPage() {
  const [tickets, setTickets] = useState([]);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [selectedId, setSelectedId] = useState('');
  const [messages, setMessages] = useState([]);
  const [reply, setReply] = useState('');
  const [replyAttachment, setReplyAttachment] = useState(null);
  const [templateKind, setTemplateKind] = useState('auto');
  const [serviceWindowOpen, setServiceWindowOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [mediaLinks, setMediaLinks] = useState({});
  const [historyMessages, setHistoryMessages] = useState([]);
  const [historyCursor, setHistoryCursor] = useState('');
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [ticketDetails, setTicketDetails] = useState(null);
  const [safetyNotes, setSafetyNotes] = useState('');
  const [notifySafetyParticipant, setNotifySafetyParticipant] = useState(true);
  const [safetyBusy, setSafetyBusy] = useState(false);
  const [safetyFeedback, setSafetyFeedback] = useState(null);
  const [assistantFailures, setAssistantFailures] = useState([]);
  const [assistantFailuresBusy, setAssistantFailuresBusy] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState('');
  const fileInputRef = useRef(null);

  const filteredTickets = useMemo(() => {
    if (categoryFilter === 'all') return tickets;
    return tickets.filter((ticket) => normalizeCategory(ticket) === categoryFilter);
  }, [tickets, categoryFilter]);

  const categoryCounts = useMemo(() => {
    const counts = { all: tickets.length };
    for (const ticket of tickets) {
      const cat = normalizeCategory(ticket);
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [tickets]);

  const selected = useMemo(
    () => tickets.find((ticket) => ticket.id === selectedId) || null,
    [tickets, selectedId],
  );

  const selectedCategory = useMemo(
    () => String(ticketDetails?.category || normalizeCategory(selected || {})).trim().toLowerCase(),
    [selected, ticketDetails],
  );

  const safetyMeta = useMemo(
    () => resolveSafetyMeta(selected, ticketDetails),
    [selected, ticketDetails],
  );

  const isSafetyTicket = Boolean(
    selected
    && (
      selectedCategory === 'safety_incident'
      || safetyMeta.pendingAdminSuspension
      || safetyMeta.moderationOutcome
      || safetyMeta.reportedUid
      || safetyMeta.reportedIdentityId
    ),
  );

  const displayedMessages = useMemo(() => {
    const byId = new Map();
    for (const message of [...historyMessages, ...messages]) byId.set(message.id, message);
    return [...byId.values()].sort((left, right) => Number(left.createdAtMs || 0) - Number(right.createdAtMs || 0));
  }, [historyMessages, messages]);

  useEffect(() => {
    let unsubscribe = () => {};
    let active = true;
    getFirebaseClients().then((clients) => {
      if (!active || !clients) return;
      const { db, firestoreModule } = clients;
      unsubscribe = firestoreModule.onSnapshot(
        firestoreModule.query(firestoreModule.collection(db, 'supportTickets'), firestoreModule.orderBy('updatedAt', 'desc'), firestoreModule.limit(100)),
        (snapshot) => {
          const rows = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
          setTickets(rows);
          setSelectedId((current) => current || rows[0]?.id || '');
        },
      );
    }).catch(() => setNotice('Unable to load support tickets.'));
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!filteredTickets.length) return;
    if (!filteredTickets.some((ticket) => ticket.id === selectedId)) {
      setSelectedId(filteredTickets[0].id);
    }
  }, [filteredTickets, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      setTicketDetails(null);
      setServiceWindowOpen(true);
      return undefined;
    }
    setHistoryMessages([]);
    setHistoryCursor('');
    setHistoryHasMore(false);
    setTicketDetails(null);
    setReplyAttachment(null);
    setTemplateKind('auto');
    setSafetyNotes('');
    setNotifySafetyParticipant(true);
    setSafetyFeedback(null);
    if (fileInputRef.current) fileInputRef.current.value = '';

    let unsubscribeMessages = () => {};
    let unsubscribeConversation = () => {};
    let active = true;
    getFirebaseClients().then((clients) => {
      if (!active || !clients) return;
      const { db, firestoreModule } = clients;
      const messagesRef = firestoreModule.collection(db, 'supportTickets', selectedId, 'messages');
      unsubscribeMessages = firestoreModule.onSnapshot(
        firestoreModule.query(messagesRef, firestoreModule.orderBy('createdAtMs', 'asc'), firestoreModule.limit(200)),
        (snapshot) => setMessages(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))),
      );
      clients.httpsCallable(clients.functions, 'markWhatsAppSupportTicketRead')({ ticketId: selectedId }).catch(() => {});
      clients.httpsCallable(clients.functions, 'getWhatsAppSupportTicketDetails')({ ticketId: selectedId })
        .then((result) => {
          if (!active) return;
          const details = result.data || null;
          setTicketDetails(details);
          const convIdentityId = String(details?.participant?.identityId || selected?.identityId || '').trim();
          if (convIdentityId) {
            unsubscribeConversation = firestoreModule.onSnapshot(
              firestoreModule.doc(db, 'whatsappConversations', convIdentityId),
              (convSnap) => {
                if (!active) return;
                const convData = convSnap.exists() ? (convSnap.data() || {}) : {};
                const expiresMs = Number(convData.customerServiceWindowExpiresAtMs || 0) || 0;
                const lastInboundMs = Number(convData.lastInboundMessageAtMs || 0) || 0;
                const open = expiresMs ? expiresMs > Date.now() : (lastInboundMs ? (Date.now() - lastInboundMs) <= 24 * 60 * 60 * 1000 : false);
                setServiceWindowOpen(open);
              },
              () => {},
            );
          }
        })
        .catch(() => {});
    }).catch(() => setNotice('Unable to load this ticket conversation.'));
    return () => {
      active = false;
      unsubscribeMessages();
      unsubscribeConversation();
    };
  }, [selectedId, selected?.identityId]);

  async function assignToMe() {
    if (!selected) return;
    setBusy(true); setNotice('');
    try {
      const clients = await getFirebaseClients();
      await clients.httpsCallable(clients.functions, 'assignWhatsAppSupportTicket')({ ticketId: selected.id });
      setNotice('Ticket assigned to you.');
    } catch (error) { setNotice(error?.message || 'Unable to assign this ticket.'); }
    finally { setBusy(false); }
  }

  async function loadConversationHistory({ refreshLatest = false } = {}) {
    if (!selected?.identityId || historyBusy) return;
    const isInitialLoad = historyMessages.length === 0;
    const useRefresh = refreshLatest || isInitialLoad;
    const cursorToUse = useRefresh ? '' : historyCursor;
    setHistoryBusy(true); setNotice('');
    try {
      const clients = await getFirebaseClients();
      const result = await clients.httpsCallable(clients.functions, 'getWhatsAppConversationHistory')({
        identityId: selected.identityId,
        pageSize: 50,
        cursor: cursorToUse,
      });
      const payload = result.data || {};
      setHistoryMessages((current) => {
        const byId = new Map(current.map((item) => [item.id, item]));
        for (const item of payload.messages || []) byId.set(item.id, { ...item, fromHistory: true });
        return [...byId.values()].sort((left, right) => Number(left.createdAtMs || 0) - Number(right.createdAtMs || 0));
      });
      if (!useRefresh || isInitialLoad) {
        setHistoryCursor(String(payload.nextCursor || ''));
        setHistoryHasMore(payload.hasMore === true);
      }
    } catch (error) { setNotice(error?.message || 'Unable to load conversation history.'); }
    finally { setHistoryBusy(false); }
  }

  async function changeStatus(status) {
    if (!selected || !TICKET_STATES.includes(status)) return;
    setBusy(true); setNotice('');
    try {
      const clients = await getFirebaseClients();
      await clients.httpsCallable(clients.functions, 'setWhatsAppSupportTicketState')({ ticketId: selected.id, status });
      setNotice(`Ticket marked ${status.replaceAll('_', ' ')}.`);
    } catch (error) { setNotice(error?.message || 'Unable to update this ticket.'); }
    finally { setBusy(false); }
  }

  async function handleSelectAttachment(event) {
    const file = event.target?.files?.[0];
    if (!file) return;
    setNotice('');
    try {
      const payload = await fileToAdminAttachmentPayload(file);
      setReplyAttachment(payload);
      if (templateKind === 'case_notice') setTemplateKind('auto');
    } catch (error) {
      setReplyAttachment(null);
      setNotice(error?.message || 'Unable to attach file.');
    } finally {
      if (event.target) event.target.value = '';
    }
  }

  async function sendReply(event) {
    event.preventDefault();
    const text = reply.trim();
    if (!selected || !text) return;
    setBusy(true); setNotice('');
    const replyId = createClientReplyId('reply');
    try {
      const result = await sendAdminDirectWhatsAppMessage({
        ticketId: selected.id,
        identityId: selected.identityId || ticketDetails?.participant?.identityId || '',
        requestId: selected.requestId || '',
        replyId,
        text,
        attachment: replyAttachment,
        templateKind: replyAttachment && templateKind === 'case_notice' ? 'auto' : templateKind,
        referenceCode: safetyMeta.caseReference || selected.caseReference || '',
        caseSubject: selected.subject || 'Account & Support Update',
      });
      setReply('');
      setReplyAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (result?.idempotent) {
        setNotice('Reply request already processed.');
      } else if (result?.deliveryMode === 'template') {
        setNotice(`WhatsApp template reply sent${result.templateName ? ` (${result.templateName})` : ''}.`);
      } else if (result?.deliveryMode === 'media') {
        setNotice('WhatsApp reply with attachment sent.');
      } else {
        setNotice('WhatsApp reply sent.');
      }
    } catch (error) { setNotice(error?.message || 'Unable to send this reply.'); }
    finally { setBusy(false); }
  }

  async function handleSafetyReview(decision) {
    if (!selected || safetyBusy) return;
    setSafetyBusy(true);
    setSafetyFeedback(null);
    setNotice('');
    try {
      const submittedNotes = String(safetyNotes || '').trim();
      const result = await reviewWhatsAppSafetyCase({
        ticketId: selected.id,
        decision,
        adminNotes: submittedNotes,
        notifyParticipant: notifySafetyParticipant,
      });
      setSafetyNotes('');
      const outcomeCode = result?.outcome || (decision === 'approve_suspension' ? 'suspension_approved' : 'freeze_lifted');
      setTicketDetails((current) => ({
        ...(current || {}),
        caseReference: result?.caseReference || current?.caseReference || selected.caseReference || '',
        metadata: {
          ...(current?.metadata || {}),
          pendingAdminSuspension: false,
          freezeApplied: false,
          moderationOutcome: outcomeCode,
          reviewedAtMs: Date.now(),
          ...(submittedNotes ? { adminNotes: submittedNotes } : {}),
        },
      }));
      const clients = await getFirebaseClients();
      if (clients) {
        const refreshed = await clients.httpsCallable(clients.functions, 'getWhatsAppSupportTicketDetails')({ ticketId: selected.id }).catch(() => null);
        if (refreshed?.data) setTicketDetails(refreshed.data);
      }
      const outcomeLabel = decision === 'approve_suspension'
        ? `Suspension approved for ${result?.caseReference || 'safety case'}.`
        : `Temporary freeze lifted for ${result?.caseReference || 'safety case'}.`;
      const fullMessage = `${outcomeLabel}${result?.participantNotified ? ' Participant notified.' : ''}`;
      setSafetyFeedback({ tone: 'success', text: fullMessage });
      setNotice(fullMessage);
    } catch (error) {
      const errorText = error?.message || 'Unable to review this safety case.';
      setSafetyFeedback({ tone: 'error', text: errorText });
      setNotice(errorText);
    } finally {
      setSafetyBusy(false);
    }
  }

  async function loadAttachment(message) {
    if (!selected || !canDownloadMedia(message)) return;
    setNotice('');
    try {
      const data = await getWhatsAppSupportMediaUrl({
        ticketId: selected.id,
        messageId: message.id,
      });
      setMediaLinks((current) => ({ ...current, [message.id]: data }));
    } catch (error) {
      setNotice(error?.message || 'Unable to open this support attachment.');
    }
  }

  async function loadAssistantFailures() {
    if (assistantFailuresBusy) return;
    setAssistantFailuresBusy(true);
    setNotice('');
    try {
      const clients = await getFirebaseClients();
      const result = await clients.httpsCallable(clients.functions, 'listWhatsAppAssistantFailures')({});
      setAssistantFailures(Array.isArray(result.data?.jobs) ? result.data.jobs : []);
    } catch (error) {
      setNotice(error?.message || 'Unable to load assistant diagnostics.');
    } finally {
      setAssistantFailuresBusy(false);
    }
  }

  async function retryAssistantJob(job) {
    if (!job?.jobId || job.manualRecoveryAvailable !== true || retryingJobId) return;
    setRetryingJobId(job.jobId);
    setNotice('');
    try {
      const clients = await getFirebaseClients();
      const result = await clients.httpsCallable(clients.functions, 'retryWhatsAppAssistantJob')({ jobId: job.jobId });
      setNotice(result.data?.queued ? 'Safe classifier retry queued.' : result.data?.duplicate ? 'A safe retry was already queued.' : 'The assistant job was not queued.');
      await loadAssistantFailures();
    } catch (error) {
      setNotice(error?.message || 'Unable to queue a safe assistant retry.');
    } finally {
      setRetryingJobId('');
    }
  }

  const selectedCategoryMeta = CATEGORY_META[selectedCategory] || CATEGORY_META.general_support;
  const selectedPriority = normalizePriority(selected || {});
  const keepAiActive = Boolean(ticketDetails?.keepAiActive ?? selected?.keepAiActive);

  return (
    <section className="grid w-full min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
      <div className="w-full min-w-0 rounded-[28px] border border-white/10 bg-white/5 p-4 shadow-glow sm:p-5">
        <div className="mb-4 flex items-center gap-3">
          <span className="rounded-2xl bg-brand/20 p-3 text-brand-soft"><Headphones className="h-5 w-5" /></span>
          <div>
            <h1 className="text-lg font-bold">Support & safety inbox</h1>
            <p className="text-xs text-ink-300">Tickets, bugs, payments & safety moderation</p>
          </div>
        </div>

        <div className="mb-4 flex flex-wrap gap-1.5 rounded-2xl border border-white/10 bg-black/20 p-1.5">
          {CATEGORY_TABS.map((tab) => {
            const count = categoryCounts[tab.id] || 0;
            const activeTab = categoryFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition ${
                  activeTab ? 'bg-brand text-white' : 'text-ink-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                {tab.label}{count > 0 ? ` (${count})` : ''}
              </button>
            );
          })}
        </div>

        <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-1">
          {filteredTickets.map((ticket) => {
            const cat = normalizeCategory(ticket);
            const catMeta = CATEGORY_META[cat] || CATEGORY_META.general_support;
            const priority = normalizePriority(ticket);
            const pendingSafety = Boolean(ticket.pendingAdminSuspension || ticket.metadata?.pendingAdminSuspension);
            return (
              <button
                key={ticket.id}
                type="button"
                onClick={() => setSelectedId(ticket.id)}
                className={`w-full rounded-2xl border p-4 text-left transition ${
                  selectedId === ticket.id
                    ? 'border-brand/60 bg-brand/10'
                    : pendingSafety
                      ? 'border-rose-400/30 bg-rose-500/[0.06] hover:bg-rose-500/10'
                      : 'border-white/10 bg-black/10 hover:bg-white/5'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-sm font-bold">{ticket.subject || 'Support request'}</span>
                  <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-ink-200">
                    {String(ticket.status || 'open').replaceAll('_', ' ')}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
                  <span className={`rounded-full border px-2 py-0.5 ${catMeta.badgeClass}`}>
                    {catMeta.label}
                  </span>
                  {PRIORITY_META[priority] ? (
                    <span className={`rounded-full border px-2 py-0.5 uppercase ${PRIORITY_META[priority]}`}>
                      {priority}
                    </span>
                  ) : null}
                  {ticket.caseReference ? (
                    <span className="rounded-full border border-white/15 bg-black/25 px-2 py-0.5 font-mono text-ink-200">
                      {ticket.caseReference}
                    </span>
                  ) : null}
                  {ticket.keepAiActive ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/25 bg-teal-500/10 px-2 py-0.5 text-teal-200">
                      <Bot className="h-3 w-3" />AI active
                    </span>
                  ) : null}
                  {pendingSafety ? (
                    <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-amber-200">
                      Review freeze
                    </span>
                  ) : null}
                </div>

                <p className="mt-2 flex items-center gap-2 truncate text-xs text-ink-300">
                  <span>{ticket.role || 'customer'}{ticket.requestId ? ` · Request ${ticket.requestId}` : ''}</span>
                  {Number(ticket.unreadCount || 0) > 0 ? (
                    <span className="rounded-full bg-rose-500/20 px-2 py-0.5 font-bold text-rose-200">
                      {Math.min(99, Number(ticket.unreadCount))} unread
                    </span>
                  ) : null}
                </p>
              </button>
            );
          })}
          {!filteredTickets.length ? (
            <p className="rounded-2xl border border-dashed border-white/15 p-5 text-sm text-ink-300">
              {tickets.length ? 'No tickets match this category filter.' : 'No support tickets yet.'}
            </p>
          ) : null}
        </div>

        <div className="mt-6 border-t border-white/10 pt-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-bold"><AlertTriangle className="h-4 w-4 text-amber-300" />Assistant failures</div>
            <button type="button" onClick={loadAssistantFailures} disabled={assistantFailuresBusy} className="rounded-lg border border-white/15 p-2 text-ink-200 disabled:opacity-50" aria-label="Refresh assistant failures"><RotateCw className={`h-4 w-4 ${assistantFailuresBusy ? 'animate-spin' : ''}`} /></button>
          </div>
          <p className="mt-2 text-xs text-ink-400">Only safe failures before tool execution or message sending can be retried here.</p>
          <div className="mt-3 space-y-2">
            {assistantFailures.map((job) => (
              <div key={job.jobId} className="rounded-xl border border-white/10 bg-black/10 p-3">
                <p className="truncate text-xs font-bold">{job.errorCode || 'Assistant failure'} · {job.phase || 'unknown phase'}</p>
                <p className="mt-1 text-[11px] text-ink-400">Attempt {job.attemptCount || 0}{job.updatedAtMs ? ` · ${new Date(job.updatedAtMs).toLocaleString()}` : ''}</p>
                {job.manualRecoveryAvailable ? <button type="button" onClick={() => retryAssistantJob(job)} disabled={Boolean(retryingJobId)} className="mt-2 rounded-lg border border-amber-300/20 px-2 py-1 text-xs font-bold text-amber-200 disabled:opacity-50">{retryingJobId === job.jobId ? 'Queueing…' : 'Retry safe classifier step'}</button> : <p className="mt-2 text-[11px] text-ink-400">Manual retry unavailable; inspect before taking action.</p>}
              </div>
            ))}
            {!assistantFailures.length && !assistantFailuresBusy ? <p className="text-xs text-ink-400">Load the latest failed jobs when an investigation is needed.</p> : null}
          </div>
        </div>
      </div>

      <div className="flex min-h-[70vh] w-full min-w-0 flex-col rounded-[28px] border border-white/10 bg-white/5 p-4 shadow-glow sm:p-5">
        {selected ? <>
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
              <p className="break-all text-[11px] font-bold uppercase tracking-[0.2em] text-brand-soft">Ticket {selected.id}</p>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${selectedCategoryMeta.badgeClass}`}>
                  {selectedCategoryMeta.label}
                </span>
                {PRIORITY_META[selectedPriority] ? (
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${PRIORITY_META[selectedPriority]}`}>
                    {selectedPriority} priority
                  </span>
                ) : null}
                {safetyMeta.caseReference ? (
                  <span className="rounded-full border border-white/15 bg-black/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-white">
                    {safetyMeta.caseReference}
                  </span>
                ) : null}
                {keepAiActive ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/25 bg-teal-500/10 px-2 py-0.5 text-[10px] font-semibold text-teal-200">
                    <Bot className="h-3 w-3" />AI stays active
                  </span>
                ) : null}
              </div>
              <h2 className="mt-1.5 break-words text-xl font-bold">{selected.subject || 'Support request'}</h2>
              <p className="mt-1 break-words text-xs text-ink-300">
                {selected.requestId ? `Request ${selected.requestId}` : 'General support'} · {selected.role || 'customer'}
                {selected.assignedAdminUid ? ` · Assigned to ${selected.assignedAdminUid}` : ''}
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={assignToMe} className="rounded-xl border border-white/15 px-3 py-2 text-sm font-bold disabled:opacity-50">
                Assign to me
              </button>
              <button type="button" disabled={busy || ['resolved', 'closed'].includes(selected.status)} onClick={() => changeStatus('resolved')} className="rounded-xl border border-emerald-300/20 px-3 py-2 text-sm font-bold text-emerald-200 disabled:opacity-50">
                Return to AI
              </button>
              <select aria-label="Ticket status" disabled={busy} value={selected.status || 'open'} onChange={(event) => changeStatus(event.target.value)} className="rounded-xl border border-white/15 bg-ink-900 px-3 py-2 text-sm text-white">
                {TICKET_STATES.map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}
              </select>
            </div>
          </div>

          <div className="grid gap-2 border-b border-white/10 py-3 text-xs text-ink-300 sm:grid-cols-2">
            <p>
              Participant: <span className="font-bold text-white">{ticketDetails?.participant?.name || selected.linkedUid || selected.principalId || 'Guest WhatsApp user'}</span>
              {' · '}
              {ticketDetails?.participant?.role || selected.role || 'unknown'}
              {ticketDetails?.participant?.whatsappMasked ? ` · WhatsApp ${ticketDetails.participant.whatsappMasked}` : ''}
            </p>
            <p>
              Linked account: <span className="font-bold text-white">{ticketDetails?.participant?.linked ? ticketDetails.participant.uid : 'not linked'}</span>
            </p>
            {ticketDetails?.aiSummary ? (
              <p className="sm:col-span-2">AI escalation summary: <span className="text-white">{ticketDetails.aiSummary}</span></p>
            ) : null}
          </div>

          {isSafetyTicket ? (
            <div className="mt-4 rounded-2xl border border-rose-400/25 bg-rose-500/[0.07] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-rose-300" />
                    <h3 className="text-sm font-bold text-white">Safety & Conduct Case Review</h3>
                    {safetyMeta.pendingAdminSuspension ? (
                      <span className="rounded-full border border-amber-400/35 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                        Pending admin suspension review
                      </span>
                    ) : safetyMeta.moderationOutcome === 'suspension_approved' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-bold text-rose-200">
                        <ShieldX className="h-3.5 w-3.5" />Suspension approved
                      </span>
                    ) : safetyMeta.moderationOutcome === 'freeze_lifted' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-200">
                        <CheckCircle2 className="h-3.5 w-3.5" />Temporary freeze lifted
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-xs text-ink-200">
                    Reported account:{' '}
                    <span className="font-semibold text-white">
                      {safetyMeta.reportedRole || 'participant'}
                    </span>
                    {safetyMeta.reportedUid ? (
                      <span className="font-mono text-ink-300"> ({safetyMeta.reportedUid})</span>
                    ) : null}
                    {safetyMeta.incidentType ? ` · Incident: ${safetyMeta.incidentType.replaceAll('_', ' ')}` : ''}
                    {safetyMeta.freezeApplied ? ' · Matching / booking temporarily frozen' : ''}
                  </p>
                  {safetyMeta.reviewedAtMs ? (
                    <p className="mt-1 text-[11px] text-ink-300">
                      Reviewed {new Date(safetyMeta.reviewedAtMs).toLocaleString()}
                      {safetyMeta.reviewedBy ? ` by ${safetyMeta.reviewedBy}` : ''}
                      {safetyMeta.adminNotes ? ` — “${safetyMeta.adminNotes}”` : ''}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <div className="space-y-2">
                  <textarea
                    value={safetyNotes}
                    onChange={(event) => setSafetyNotes(event.target.value)}
                    rows={2}
                    maxLength={1000}
                    disabled={safetyBusy}
                    placeholder="Admin review notes (optional, shared in participant notice if suspension is approved)…"
                    className="w-full resize-y rounded-xl border border-white/15 bg-ink-900/90 px-3 py-2 text-xs text-white outline-none placeholder:text-slate-500 focus:border-brand disabled:opacity-60"
                  />
                  <label className="inline-flex items-center gap-2 text-xs text-ink-200">
                    <input
                      type="checkbox"
                      checked={notifySafetyParticipant}
                      onChange={(event) => setNotifySafetyParticipant(event.target.checked)}
                      disabled={safetyBusy}
                      className="h-4 w-4 rounded border-white/20 bg-ink-900 text-brand"
                    />
                    Notify reported participant via WhatsApp (template if outside 24h) & in-app notice
                  </label>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={safetyBusy}
                    onClick={() => handleSafetyReview('lift_freeze')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-100 transition hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    {safetyBusy ? 'Saving…' : 'Lift freeze'}
                  </button>
                  <button
                    type="button"
                    disabled={safetyBusy}
                    onClick={() => handleSafetyReview('approve_suspension')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-600/80 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-rose-600 disabled:opacity-50"
                  >
                    <ShieldX className="h-4 w-4" />
                    {safetyBusy ? 'Saving…' : 'Approve suspension'}
                  </button>
                </div>
              </div>
              {safetyFeedback ? (
                <p
                  role={safetyFeedback.tone === 'error' ? 'alert' : 'status'}
                  className={`mt-3 rounded-xl border px-3 py-2 text-xs font-medium ${
                    safetyFeedback.tone === 'error'
                      ? 'border-rose-400/40 bg-rose-500/15 text-rose-100'
                      : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-100'
                  }`}
                >
                  {safetyFeedback.text}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-between border-b border-white/10 py-2 text-xs">
            <span className={serviceWindowOpen ? 'text-emerald-300' : 'text-amber-300'}>
              {selected.identityId
                ? (serviceWindowOpen
                  ? '24h WhatsApp window active · direct text & media available'
                  : 'Outside 24h WhatsApp window · replies send via approved Utility template')
                : 'No WhatsApp thread linked'}
            </span>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => loadConversationHistory({ refreshLatest: true })} disabled={historyBusy || !selected.identityId} className="font-bold text-brand-soft underline disabled:opacity-50">
                {historyBusy ? 'Loading history…' : historyMessages.length ? 'Refresh conversation history' : 'Load conversation history'}
              </button>
              {historyHasMore ? (
                <button type="button" onClick={() => loadConversationHistory({ refreshLatest: false })} disabled={historyBusy || !selected.identityId} className="font-bold text-ink-300 underline hover:text-white disabled:opacity-50">
                  Load older history
                </button>
              ) : null}
            </div>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto py-5">
            {displayedMessages.map((message) => {
              const mediaLink = mediaLinks[message.id];
              const mediaLinkExpired = Number(mediaLink?.expiresAtMs || 0) <= Date.now();
              const downloadable = canDownloadMedia(message);
              const isAdminSide = message.senderType === 'admin' || message.senderType === 'support';
              const isOutboundHistory = !isAdminSide && message.direction === 'outbound';
              return (
                <div key={message.id} className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-6 ${isAdminSide ? 'ml-auto bg-brand/20 text-white' : isOutboundHistory ? 'ml-auto bg-white/10 text-ink-100' : 'bg-black/20 text-ink-100'}`}>
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-ink-300">
                    {isAdminSide ? 'Support team' : isOutboundHistory ? 'Uncedo WhatsApp' : 'Customer / helper'}
                    {message.media?.filename ? ` · ${message.media.filename}` : ''}
                  </p>
                  <p className="whitespace-pre-wrap">{message.text || `[${message.type || 'attachment'}]`}</p>
                  {downloadable ? (
                    mediaLink && !mediaLinkExpired ? (
                      <a className="mt-2 inline-block text-xs font-bold text-brand-soft underline" href={mediaLink.url} target="_blank" rel="noreferrer">
                        Open attachment (temporary link)
                      </a>
                    ) : (
                      <button className="mt-2 block text-xs font-bold text-brand-soft underline" type="button" onClick={() => loadAttachment(message)}>
                        Load secure attachment{message.media?.filename ? ` (${message.media.filename})` : ''}
                      </button>
                    )
                  ) : null}
                  {message.deliveryStatus === 'outcome_unknown' ? (
                    <p className="mt-2 text-xs text-amber-300">Delivery outcome unknown; do not resend without checking.</p>
                  ) : null}
                </div>
              );
            })}
            {!displayedMessages.length ? <p className="text-sm text-ink-300">No messages are attached yet.</p> : null}
            {historyMessages.length && !historyHasMore ? <p className="text-center text-[11px] text-ink-400">All available conversation history is loaded.</p> : null}
          </div>

          <form onSubmit={sendReply} className="space-y-2.5 border-t border-white/10 pt-4">
            {!serviceWindowOpen && selected.identityId ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-300">
                <span>Template mode for outreach outside 24h:</span>
                <select
                  aria-label="Ticket outreach template"
                  value={replyAttachment && templateKind === 'case_notice' ? 'auto' : templateKind}
                  onChange={(event) => setTemplateKind(event.target.value)}
                  disabled={busy}
                  className="rounded-lg border border-white/15 bg-ink-900 px-2.5 py-1 text-xs text-white outline-none focus:border-brand"
                >
                  <option value="auto">Generic admin message (text / media)</option>
                  <option value="case_notice" disabled={Boolean(replyAttachment)}>
                    Case notice (text only)
                  </option>
                </select>
              </div>
            ) : null}

            {replyAttachment ? (
              <div className="inline-flex max-w-full items-center gap-2 rounded-xl border border-teal-400/25 bg-teal-500/10 px-3 py-1.5 text-xs text-teal-100">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-teal-300" />
                <span className="truncate font-medium">{replyAttachment.filename}</span>
                <span className="shrink-0 font-mono text-[11px] text-teal-300">
                  {replyAttachment.size >= 1024 * 1024
                    ? `${(replyAttachment.size / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.max(1, Math.round(replyAttachment.size / 1024))} KB`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setReplyAttachment(null);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  aria-label="Remove attachment"
                  className="rounded p-0.5 text-teal-200 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null}

            <div className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept={ADMIN_ATTACHMENT_ACCEPT}
                onChange={handleSelectAttachment}
                className="hidden"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                title="Attach JPG, PNG, WEBP, PDF, TXT, DOC, or DOCX"
                aria-label="Attach file to ticket reply"
                className="inline-flex items-center gap-1.5 rounded-2xl border border-white/15 bg-white/5 px-3 py-3 text-sm font-bold text-ink-100 transition hover:bg-white/10 disabled:opacity-50"
              >
                <Paperclip className="h-4 w-4 text-teal-300" />
              </button>
              <textarea
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                maxLength={3500}
                rows={2}
                placeholder="Reply to the customer or helper on WhatsApp…"
                className="min-w-0 flex-1 resize-y rounded-2xl border border-white/15 bg-ink-900 px-4 py-3 text-sm text-white outline-none focus:border-brand"
              />
              <button disabled={busy || !reply.trim()} className="self-end rounded-2xl bg-brand px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
                <Send className="mr-2 inline h-4 w-4" />{busy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </form>
        </> : <div className="m-auto max-w-sm text-center text-ink-300"><ShieldAlert className="mx-auto mb-3 h-8 w-8" /><p>Select a support ticket to review.</p></div>}
        {notice ? <p role="status" className="mt-3 text-sm text-brand-soft">{notice}</p> : null}
      </div>
    </section>
  );
}
