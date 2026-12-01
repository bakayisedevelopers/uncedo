import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, MessageSquare, RefreshCw } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import WhatsAppTranscriptPanel from '../components/WhatsAppTranscriptPanel';
import { getHelperProfileDetails } from '../services/adminService';
import {
  formatRelativeTime,
  resolveHelperAccountMeta,
} from '../utils/adminFormat';

function HelperMessagesSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading helper WhatsApp messages">
      <div className="h-[116px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      <div className="h-[540px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
    </div>
  );
}

export default function HelperMessagesPage() {
  const { helperId } = useParams();
  const decodedHelperId = useMemo(() => {
    try {
      return decodeURIComponent(helperId || '');
    } catch {
      return helperId || '';
    }
  }, [helperId]);

  const [helper, setHelper] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const profile = await getHelperProfileDetails(decodedHelperId);
      setHelper(profile || null);
    } catch (error) {
      setLoadError(error?.message || 'Unable to load helper profile.');
    } finally {
      setIsLoading(false);
    }
  }, [decodedHelperId]);

  useEffect(() => {
    load();
  }, [load]);

  if (isLoading && !helper) {
    return <HelperMessagesSkeleton />;
  }

  if (!helper && !isLoading) {
    return (
      <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
        <p className="text-base font-semibold text-white">Helper not found</p>
        <p className="mt-1 text-sm text-slate-400">
          {loadError || 'This helper profile could not be loaded.'}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <Link
            to="/helpers"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white hover:bg-white/10"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to helpers
          </Link>
          <Link
            to="/messages"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark"
          >
            <MessageSquare className="h-4 w-4" />
            All WhatsApp messages
          </Link>
        </div>
      </div>
    );
  }

  const displayName = helper.fullName || helper.displayName || helper.email || helper.uid;
  const accountMeta = resolveHelperAccountMeta(helper);
  const hasLinkedWhatsApp = Boolean(helper.whatsappLinked && helper.whatsappPhoneNumber);
  const hasConversationChannel = Boolean(helper.identityId || hasLinkedWhatsApp);
  const helperDetailsPath = `/helpers/${encodeURIComponent(helper.uid)}`;
  const lastSeenSource = helper.whatsappLastSeenAtMs || helper.updatedAt || helper.lastActiveAt || helper.createdAt;

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1.5">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <Link to="/helpers" className="text-teal-300 hover:underline">
              Helpers
            </Link>
            <span aria-hidden="true">/</span>
            <Link to={helperDetailsPath} className="truncate text-teal-300 hover:underline">
              {displayName}
            </Link>
            <span aria-hidden="true">/</span>
            <span className="text-slate-300">WhatsApp messages</span>
          </nav>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
            <span className={`font-semibold ${accountMeta.textClass}`}>{accountMeta.label}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            {hasLinkedWhatsApp ? (
              <span className="font-mono text-emerald-400 tabular-nums">
                WhatsApp linked · {helper.whatsappPhoneNumber}
              </span>
            ) : (
              <span className="text-slate-400">WhatsApp not linked</span>
            )}
            {lastSeenSource ? (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="text-slate-400">Last activity {formatRelativeTime(lastSeenSource)}</span>
              </>
            ) : null}
          </div>

          <h1 className="truncate text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            {displayName} — WhatsApp messages
          </h1>
          <p className="text-sm text-slate-300">
            Live transcript of inbound helper WhatsApp messages and system responses, job offers, and status updates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Link
            to={helperDetailsPath}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Helper details
          </Link>
          <Link
            to="/messages"
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10"
          >
            <MessageSquare className="h-3.5 w-3.5 text-teal-300" />
            All messages
          </Link>
          <button
            type="button"
            onClick={load}
            disabled={isLoading}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      {loadError ? (
        <div role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {loadError}
        </div>
      ) : null}

      {hasConversationChannel ? (
        <WhatsAppTranscriptPanel
          identityId={helper.identityId}
          participantUid={helper.uid}
          participantName={displayName}
          participantRole="helper"
          isGuest={false}
          whatsappPhoneNumber={helper.whatsappPhoneNumber}
          emptyTitle="No WhatsApp messages recorded for this helper yet"
          emptyDescription="Once this helper messages the WhatsApp bot or receives automated job offers and system replies, the live exchange will appear here."
        />
      ) : (
        <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
          <MessageSquare className="mx-auto h-7 w-7 text-slate-500" />
          <p className="mt-3 text-base font-semibold text-white">No WhatsApp number linked to this helper</p>
          <p className="mx-auto mt-1 max-w-lg text-sm text-slate-400">
            This helper has not linked a WhatsApp number yet. When they link their WhatsApp account or interact with the helper bot, messages will stream here automatically.
          </p>
          <Link
            to={helperDetailsPath}
            className="mt-5 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to helper profile
          </Link>
        </div>
      )}
    </div>
  );
}
