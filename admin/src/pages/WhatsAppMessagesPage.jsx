import { useCallback, useEffect, useMemo, useState } from 'react';
import { MessageSquare, RefreshCw, Search } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import WhatsAppTranscriptPanel from '../components/WhatsAppTranscriptPanel';
import {
  listWhatsAppThreadsDirectory,
  subscribeToWhatsAppConversations,
} from '../services/adminService';
import { formatCount, formatRelativeTime } from '../utils/adminFormat';
import { buildWhatsAppThreadSummaries } from '../utils/whatsappTranscript';

const AUDIENCE_TABS = [
  { id: 'all', label: 'All threads' },
  { id: 'customers', label: 'All customers' },
  { id: 'registered_customers', label: 'Non-guest' },
  { id: 'guests', label: 'WhatsApp guests' },
  { id: 'helpers', label: 'Helpers' },
];

function MessagesDirectorySkeleton() {
  return (
    <div className="grid w-full min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)]" aria-busy="true" aria-label="Loading WhatsApp messages directory">
      <div className="h-[640px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      <div className="h-[640px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
    </div>
  );
}

export default function WhatsAppMessagesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialIdentityId = searchParams.get('identityId') || '';

  const [directoryData, setDirectoryData] = useState({
    customers: [],
    helpers: [],
    whatsappIdentities: [],
    whatsappConversations: [],
    recentMessages: [],
  });
  const [selectedIdentityId, setSelectedIdentityId] = useState(initialIdentityId);
  const [audienceFilter, setAudienceFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const result = await listWhatsAppThreadsDirectory();
      setDirectoryData({
        customers: result.customers || [],
        helpers: result.helpers || [],
        whatsappIdentities: result.whatsappIdentities || [],
        whatsappConversations: result.whatsappConversations || [],
        recentMessages: result.recentMessages || [],
      });
    } catch (error) {
      setLoadError(error?.message || 'Unable to load WhatsApp conversations.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    subscribeToWhatsAppConversations(
      (liveConversations) => {
        if (!active) return;
        setDirectoryData((current) => ({
          ...current,
          whatsappConversations: liveConversations,
        }));
      },
      () => {},
    )
      .then((cleanup) => {
        if (active) {
          unsubscribe = typeof cleanup === 'function' ? cleanup : () => {};
        } else if (typeof cleanup === 'function') {
          cleanup();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const threads = useMemo(
    () => buildWhatsAppThreadSummaries(directoryData),
    [directoryData],
  );

  const filteredThreads = useMemo(() => {
    const normalizedSearch = String(search || '').trim().toLowerCase();

    return threads.filter((thread) => {
      if (audienceFilter === 'helpers' && thread.participantRole !== 'helper') return false;
      if (audienceFilter === 'customers' && thread.participantRole !== 'customer') return false;
      if (audienceFilter === 'registered_customers' && (thread.participantRole !== 'customer' || thread.isGuest)) return false;
      if (audienceFilter === 'guests' && (thread.participantRole !== 'customer' || !thread.isGuest)) return false;

      if (!normalizedSearch) return true;
      return [
        thread.displayName,
        thread.whatsappPhoneNumber,
        thread.email,
        thread.city,
        thread.identityId,
        thread.targetUid,
        thread.lastMessagePreview,
      ].some((value) => String(value || '').toLowerCase().includes(normalizedSearch));
    });
  }, [audienceFilter, search, threads]);

  useEffect(() => {
    if (!filteredThreads.length) return;
    const stillVisible = filteredThreads.some((thread) => thread.identityId === selectedIdentityId);
    if (!selectedIdentityId || !stillVisible) {
      setSelectedIdentityId(filteredThreads[0].identityId);
    }
  }, [filteredThreads, selectedIdentityId]);

  const selectedThread = useMemo(
    () => threads.find((thread) => thread.identityId === selectedIdentityId) || null,
    [selectedIdentityId, threads],
  );

  const handleSelectThread = (identityId) => {
    setSelectedIdentityId(identityId);
    const nextParams = new URLSearchParams(searchParams);
    if (identityId) nextParams.set('identityId', identityId);
    else nextParams.delete('identityId');
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-teal-300">WhatsApp conversations</p>
          <h1 className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Customer & helper WhatsApp messages
          </h1>
          <p className="text-sm leading-6 text-slate-300">
            Inspect live two-way WhatsApp interactions between customers, helpers, and the Uncedo system as replies and notifications are sent.
          </p>
        </div>

        <button
          type="button"
          onClick={load}
          disabled={isLoading}
          className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </section>

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={load}
            className="rounded-lg border border-rose-400/30 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500/20"
          >
            Retry
          </button>
        </div>
      ) : null}

      {isLoading && !threads.length ? (
        <MessagesDirectorySkeleton />
      ) : (
        <div className="grid w-full min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)] xl:items-start">
          {/* Left Pane: Thread Directory */}
          <aside className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/75">
            <div className="space-y-3 border-b border-white/10 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white">Conversations</h2>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {formatCount(filteredThreads.length)} shown
                </span>
              </div>

              <label className="relative block">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name, WhatsApp number, or message"
                  className="min-h-[38px] w-full rounded-xl border border-white/10 bg-ink-900/80 py-2 pl-9 pr-3 text-xs text-white outline-none placeholder:text-slate-500 focus:border-brand"
                />
              </label>

              <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/10 bg-ink-900/80 p-1">
                {AUDIENCE_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAudienceFilter(tab.id)}
                    className={`min-h-[32px] whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      audienceFilter === tab.id
                        ? 'bg-white/15 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredThreads.length ? (
              <div className="max-h-[66vh] divide-y divide-white/8 overflow-y-auto">
                {filteredThreads.map((thread) => {
                  const isSelected = thread.identityId === selectedThread?.identityId;
                  const roleLabel = thread.participantRole === 'helper'
                    ? 'Helper'
                    : thread.isGuest
                      ? 'WhatsApp guest'
                      : 'Non-guest customer';
                  const roleColor = thread.participantRole === 'helper'
                    ? 'text-teal-300'
                    : thread.isGuest
                      ? 'text-amber-300'
                      : 'text-emerald-400';

                  return (
                    <button
                      key={thread.identityId}
                      type="button"
                      onClick={() => handleSelectThread(thread.identityId)}
                      className={`w-full px-4 py-3.5 text-left transition ${
                        isSelected
                          ? 'bg-brand/15'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-white">
                          {thread.displayName}
                        </p>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                          {thread.lastMessageAtMs ? formatRelativeTime(thread.lastMessageAtMs) : 'No date'}
                        </span>
                      </div>

                      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
                        <span className={`font-medium ${roleColor}`}>{roleLabel}</span>
                        {thread.whatsappPhoneNumber ? (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="font-mono text-slate-300 tabular-nums">{thread.whatsappPhoneNumber}</span>
                          </>
                        ) : null}
                      </p>

                      <p className="mt-1.5 truncate text-xs text-slate-400">
                        {thread.lastMessageDirection ? (
                          <span className="text-slate-300">
                            {thread.lastMessageDirection === 'inbound' ? 'User: ' : 'System: '}
                          </span>
                        ) : null}
                        {thread.lastMessagePreview}
                      </p>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="px-5 py-12 text-center">
                <p className="text-sm font-semibold text-white">No conversations match</p>
                <p className="mt-1 text-xs text-slate-400">
                  Clear your search or switch audience tabs to see active WhatsApp users.
                </p>
                {(search || audienceFilter !== 'all') ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setAudienceFilter('all');
                    }}
                    className="mt-3 inline-flex min-h-[34px] items-center rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
                  >
                    Reset filters
                  </button>
                ) : null}
              </div>
            )}
          </aside>

          {/* Right Pane: Selected Live Transcript */}
          <div className="min-w-0">
            {selectedThread ? (
              <WhatsAppTranscriptPanel
                identityId={selectedThread.identityId}
                guestPrincipalId={selectedThread.isGuest ? selectedThread.targetUid : ''}
                participantUid={selectedThread.linkedUid || (!selectedThread.isGuest ? selectedThread.targetUid : '')}
                participantName={selectedThread.displayName}
                participantRole={selectedThread.participantRole}
                isGuest={selectedThread.isGuest}
                whatsappPhoneNumber={selectedThread.whatsappPhoneNumber}
                profilePath={selectedThread.detailPath}
                dedicatedMessagesPath={selectedThread.messagesPath}
              />
            ) : (
              <div className="flex min-h-[540px] flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
                <MessageSquare className="h-8 w-8 text-slate-500" />
                <p className="mt-3 text-base font-semibold text-white">No WhatsApp messages yet</p>
                <p className="mt-1 max-w-md text-sm text-slate-400">
                  Select a customer or helper conversation on the left to inspect live WhatsApp messages and system responses.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
