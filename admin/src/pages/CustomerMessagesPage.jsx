import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, MessageSquare, RefreshCw } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import WhatsAppTranscriptPanel from '../components/WhatsAppTranscriptPanel';
import { getCustomerProfileDetails } from '../services/adminService';
import { formatRelativeTime } from '../utils/adminFormat';

function MessagesPageSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading customer WhatsApp messages">
      <div className="h-[116px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
      <div className="h-[540px] animate-pulse rounded-2xl border border-white/10 bg-ink-800/70" />
    </div>
  );
}

export default function CustomerMessagesPage() {
  const { customerId } = useParams();
  const decodedCustomerId = useMemo(() => {
    try {
      return decodeURIComponent(customerId || '');
    } catch {
      return customerId || '';
    }
  }, [customerId]);

  const [customer, setCustomer] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const profile = await getCustomerProfileDetails(decodedCustomerId);
      setCustomer(profile || null);
    } catch (error) {
      setLoadError(error?.message || 'Unable to load customer profile.');
    } finally {
      setIsLoading(false);
    }
  }, [decodedCustomerId]);

  useEffect(() => {
    load();
  }, [load]);

  if (isLoading && !customer) {
    return <MessagesPageSkeleton />;
  }

  if (!customer && !isLoading) {
    return (
      <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
        <p className="text-base font-semibold text-white">Customer not found</p>
        <p className="mt-1 text-sm text-slate-400">
          {loadError || 'This customer or WhatsApp guest record could not be loaded.'}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <Link
            to="/customers"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white hover:bg-white/10"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to customers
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

  const isGuest = Boolean(customer.isGuest);
  const hasLinkedWhatsApp = !isGuest && customer.whatsappLinked && Boolean(customer.whatsappPhoneNumber);
  const hasConversationChannel = Boolean(customer.identityId || isGuest || hasLinkedWhatsApp);
  const displayName = (
    customer.fullName
    || customer.displayName
    || customer.whatsappPreferredName
    || customer.whatsappProfileName
    || customer.email
    || customer.whatsappPhoneNumber
    || customer.phoneNumber
    || 'Unnamed customer'
  );
  const customerDetailsPath = `/customers/${encodeURIComponent(customer.uid)}`;
  const lastSeenSource = customer.whatsappLastSeenAtMs || customer.updatedAt || customer.createdAt;

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1.5">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <Link to="/customers" className="text-teal-300 hover:underline">
              Customers
            </Link>
            <span aria-hidden="true">/</span>
            <Link to={customerDetailsPath} className="truncate text-teal-300 hover:underline">
              {displayName}
            </Link>
            <span aria-hidden="true">/</span>
            <span className="text-slate-300">WhatsApp messages</span>
          </nav>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
            <span className={isGuest ? 'font-semibold text-amber-300' : 'font-semibold text-emerald-400'}>
              {isGuest ? 'WhatsApp guest (No Firebase account)' : 'Non-guest registered customer'}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            {isGuest ? (
              <span className="font-mono text-teal-300 tabular-nums">
                WhatsApp {customer.whatsappPhoneNumber || 'number unavailable'}
              </span>
            ) : hasLinkedWhatsApp ? (
              <span className="font-mono text-emerald-400 tabular-nums">
                WhatsApp linked · {customer.whatsappPhoneNumber}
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
            Live transcript of inbound customer WhatsApp messages and automated system or support responses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Link
            to={customerDetailsPath}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Customer details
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
          identityId={customer.identityId}
          guestPrincipalId={isGuest ? customer.uid : customer.whatsappGuestPrincipalIds?.[0] || ''}
          participantUid={!isGuest ? customer.uid : ''}
          participantName={displayName}
          participantRole="customer"
          isGuest={isGuest}
          whatsappPhoneNumber={customer.whatsappPhoneNumber}
          emptyTitle="No WhatsApp messages recorded for this customer yet"
          emptyDescription="As soon as this customer sends a WhatsApp message or receives an automated system reply, the live transcript will appear here."
        />
      ) : (
        <div className="rounded-2xl border border-dashed border-white/15 bg-ink-800/50 px-6 py-12 text-center">
          <MessageSquare className="mx-auto h-7 w-7 text-slate-500" />
          <p className="mt-3 text-base font-semibold text-white">No WhatsApp account linked yet</p>
          <p className="mx-auto mt-1 max-w-lg text-sm text-slate-400">
            This non-guest customer does not have a linked WhatsApp number or WhatsApp identity yet. Once they link WhatsApp or message the bot, their conversation history will appear here.
          </p>
          <Link
            to={customerDetailsPath}
            className="mt-5 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to customer profile
          </Link>
        </div>
      )}
    </div>
  );
}
