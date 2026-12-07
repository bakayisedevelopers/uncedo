import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Loader2,
  Trash2,
} from 'lucide-react';
import {
  chargeHelperWalletSavedCardApi,
  getHelperWalletSettlementStateApi,
  initializeHelperWalletCardSettlementApi,
  isHelperWalletCashPaused,
  manageHelperSavedCardApi,
  verifyHelperWalletCardSettlementApi,
} from '../services/helperDataService';

function formatRandFromMinor(minor = 0) {
  return `R${(Math.max(0, Number(minor || 0)) / 100).toFixed(2)}`;
}

export function HelperWalletSettlementPanel({
  signedBalanceMinor = 0,
  reconciliationBlocked = false,
  profileEmail = '',
  walletNotifications = [],
  onDismissNotification,
  onRefreshWallet,
}) {
  const isNegative = Number(signedBalanceMinor) < 0;
  const owedMinor = isNegative ? Math.abs(Number(signedBalanceMinor)) : 0;
  const cashPaused = isHelperWalletCashPaused(signedBalanceMinor);

  const [panelOpen, setPanelOpen] = useState(false);
  const [loadingState, setLoadingState] = useState(false);
  const [settlementState, setSettlementState] = useState(null);
  const [mode, setMode] = useState('saved');
  const [selectedCardId, setSelectedCardId] = useState('');
  const [saveNewCard, setSaveNewCard] = useState(true);
  const [billingEmail, setBillingEmail] = useState(profileEmail || '');
  const [submitting, setSubmitting] = useState(false);
  const [cardManageBusyId, setCardManageBusyId] = useState('');
  const [verifyingCallback, setVerifyingCallback] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (profileEmail && !billingEmail) {
      setBillingEmail(profileEmail);
    }
  }, [billingEmail, profileEmail]);

  const loadSettlementState = useCallback(async () => {
    setLoadingState(true);
    try {
      const state = await getHelperWalletSettlementStateApi();
      setSettlementState(state);
      const cards = Array.isArray(state?.savedCards) ? state.savedCards : [];
      if (cards.length > 0) {
        const defaultCard = cards.find((c) => c.isDefault) || cards[0];
        setSelectedCardId((prev) => (prev && cards.some((c) => c.id === prev) ? prev : defaultCard.id));
        setMode((prev) => (prev === 'new' ? 'new' : 'saved'));
      } else {
        setSelectedCardId('');
        setMode('new');
      }
      if (state?.email) {
        setBillingEmail((prev) => prev || state.email);
      }
    } catch (err) {
      setError(err?.message || 'Unable to load Paystack card options right now.');
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    if (isNegative || panelOpen) {
      loadSettlementState();
    }
  }, [isNegative, panelOpen, loadSettlementState]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const url = new URL(window.location.href);
    const walletSettlement = url.searchParams.get('walletSettlement');
    const reference = url.searchParams.get('reference') || url.searchParams.get('trxref') || '';
    if (walletSettlement !== 'complete' || !reference) return undefined;

    let active = true;
    setPanelOpen(true);
    setVerifyingCallback(true);
    setError('');
    setFeedback('');

    verifyHelperWalletCardSettlementApi({ reference })
      .then(async (res) => {
        if (!active) return;
        await onRefreshWallet?.();
        await loadSettlementState();
        const settledRand = formatRandFromMinor(res?.amountMinor || owedMinor);
        setFeedback(
          res?.savedCard?.last4
            ? `Settled ${settledRand} via Paystack and saved ${res.savedCard.brand || 'Card'} ending in ${res.savedCard.last4}.`
            : `Settled ${settledRand} via Paystack. Your wallet balance is updated.`,
        );
        if (Array.isArray(walletNotifications) && walletNotifications.length > 0) {
          await Promise.all(walletNotifications.map((item) => onDismissNotification?.(item.id)));
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Card payment could not be verified. Your wallet balance has not changed.');
      })
      .finally(() => {
        if (!active) return;
        setVerifyingCallback(false);
        url.searchParams.delete('walletSettlement');
        url.searchParams.delete('reference');
        url.searchParams.delete('trxref');
        const cleaned = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(null, '', cleaned);
      });

    return () => {
      active = false;
    };
  }, [loadSettlementState, onDismissNotification, onRefreshWallet, owedMinor, walletNotifications]);

  const savedCards = Array.isArray(settlementState?.savedCards) ? settlementState.savedCards : [];
  const effectiveSettlementMinor = Number(settlementState?.settlementAmountMinor ?? owedMinor);
  const needsEmailInput = !settlementState?.hasEmail && !profileEmail;

  const handlePayWithSavedCard = async () => {
    if (!selectedCardId || submitting) return;
    setSubmitting(true);
    setError('');
    setFeedback('');
    try {
      const res = await chargeHelperWalletSavedCardApi({ cardId: selectedCardId });
      await onRefreshWallet?.();
      await loadSettlementState();
      setFeedback(`Settled ${formatRandFromMinor(res?.amountMinor || effectiveSettlementMinor)} using your saved card.`);
      setPanelOpen(false);
      if (Array.isArray(walletNotifications) && walletNotifications.length > 0) {
        await Promise.all(walletNotifications.map((item) => onDismissNotification?.(item.id)));
      }
    } catch (err) {
      setError(err?.message || 'Your saved card could not be charged. Try adding a new card.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePayWithNewCard = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    setFeedback('');
    try {
      const res = await initializeHelperWalletCardSettlementApi({
        saveCard: saveNewCard,
        email: needsEmailInput ? billingEmail : '',
      });
      const authUrl = String(res?.authorizationUrl || '').trim();
      let safeCheckoutUrl = '';
      try {
        const parsed = new URL(authUrl);
        if (parsed.protocol === 'https:' && ['checkout.paystack.com', 'checkout.paystack.co'].includes(parsed.hostname)) {
          safeCheckoutUrl = parsed.toString();
        }
      } catch {
        safeCheckoutUrl = '';
      }
      if (safeCheckoutUrl && typeof window !== 'undefined') {
        window.location.assign(safeCheckoutUrl);
        return;
      }
      throw new Error('Paystack did not return a checkout URL.');
    } catch (err) {
      setError(err?.message || 'Unable to open Paystack card checkout right now.');
      setSubmitting(false);
    }
  };

  const handleManageCard = async (methodId, action) => {
    if (!methodId || cardManageBusyId) return;
    setCardManageBusyId(`${methodId}:${action}`);
    setError('');
    try {
      const res = await manageHelperSavedCardApi({ methodId, action });
      const nextCards = Array.isArray(res?.savedCards) ? res.savedCards : [];
      setSettlementState((prev) => ({ ...(prev || {}), savedCards: nextCards }));
      if (nextCards.length === 0) {
        setSelectedCardId('');
        setMode('new');
      } else if (!nextCards.some((c) => c.id === selectedCardId)) {
        setSelectedCardId((nextCards.find((c) => c.isDefault) || nextCards[0]).id);
      }
    } catch (err) {
      setError(err?.message || 'Unable to update saved card right now.');
    } finally {
      setCardManageBusyId('');
    }
  };

  if (!isNegative && !verifyingCallback && !feedback && !error && savedCards.length === 0) {
    return null;
  }

  return (
    <div className="pt-4 border-t border-border space-y-4">
      {verifyingCallback && (
        <div className="flex items-center gap-2.5 text-sm font-medium text-ink-800">
          <Loader2 className="h-4 w-4 animate-spin text-tealbrand-700 shrink-0" aria-hidden="true" />
          <span>Confirming Paystack card settlement…</span>
        </div>
      )}

      {feedback && (
        <div className="flex items-start gap-2.5 text-sm font-medium text-tealbrand-900 bg-surface rounded-xl px-4 py-3 border border-tealbrand-300">
          <CheckCircle2 className="h-4 w-4 text-tealbrand-700 mt-0.5 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2.5 text-sm font-medium text-red-900 bg-red-50 rounded-xl px-4 py-3 border border-red-200">
          <AlertTriangle className="h-4 w-4 text-red-700 mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {isNegative && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle
              className={`h-4 w-4 mt-0.5 shrink-0 ${cashPaused ? 'text-red-700' : 'text-amber-700'}`}
              aria-hidden="true"
            />
            <div className="space-y-0.5 min-w-0">
              <div className="text-sm font-bold text-ink-900">
                Your balance is negative. Settle the balance.
              </div>
              <p className="text-xs text-ink-700 leading-relaxed">
                {cashPaused
                  ? `Cash job requests are paused while your balance is -R200.00 or lower (${formatRandFromMinor(owedMinor)} owed). Card-payment jobs remain active — pay the full balance by card to restore cash requests.`
                  : `Settle your ${formatRandFromMinor(owedMinor)} balance by Paystack card at any time so you do not reach the -R200.00 cash job pause.`}
              </p>
            </div>
          </div>

          {!reconciliationBlocked && (
            <button
              type="button"
              onClick={() => setPanelOpen((prev) => !prev)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-tealbrand-600 hover:bg-tealbrand-700 text-xs font-bold text-white shrink-0 min-h-[44px] whitespace-nowrap"
            >
              <CreditCard className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{panelOpen ? 'Hide Card Options' : `Settle Balance (${formatRandFromMinor(effectiveSettlementMinor)})`}</span>
            </button>
          )}
        </div>
      )}

      {reconciliationBlocked && isNegative && (
        <p className="text-xs font-medium text-red-700">
          Wallet settlement by card is temporarily paused pending account reconciliation. Please contact Uncedo support.
        </p>
      )}

      {panelOpen && isNegative && !reconciliationBlocked && (
        <div className="pt-4 border-t border-border space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-ink-900">Pay Full Negative Balance</h3>
              <p className="text-xs text-ink-600 mt-0.5">
                Settles <span className="tabular-nums-mono font-bold text-ink-900">{formatRandFromMinor(effectiveSettlementMinor)}</span> via Paystack to return your wallet to R0.00.
              </p>
            </div>
            {loadingState && (
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Checking saved cards…</span>
              </span>
            )}
          </div>

          {savedCards.length > 0 && (
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-surface border border-border">
              <button
                type="button"
                onClick={() => setMode('saved')}
                className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors min-h-[40px] whitespace-nowrap ${
                  mode === 'saved'
                    ? 'bg-tealbrand-600 text-white'
                    : 'text-ink-700 hover:text-ink-900'
                }`}
              >
                Pay with saved card
              </button>
              <button
                type="button"
                onClick={() => setMode('new')}
                className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors min-h-[40px] whitespace-nowrap ${
                  mode === 'new'
                    ? 'bg-tealbrand-600 text-white'
                    : 'text-ink-700 hover:text-ink-900'
                }`}
              >
                Add a new card
              </button>
            </div>
          )}

          {savedCards.length > 0 && mode === 'saved' && (
            <div className="space-y-3">
              <div className="divide-y divide-border border-y border-border bg-surface">
                {savedCards.map((card) => {
                  const selected = selectedCardId === card.id;
                  const busyDefault = cardManageBusyId === `${card.id}:set_default`;
                  const busyRemove = cardManageBusyId === `${card.id}:remove`;
                  return (
                    <div
                      key={card.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-3"
                    >
                      <label className="flex items-center gap-3 cursor-pointer min-h-[44px] flex-1 min-w-0">
                        <input
                          type="radio"
                          name="helperSettlementSavedCard"
                          checked={selected}
                          onChange={() => setSelectedCardId(card.id)}
                          className="h-4 w-4 text-tealbrand-600 focus:ring-tealbrand-600"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-ink-900 truncate">
                            {card.brand || 'Card'} · <span className="tabular-nums-mono">•••• {card.last4}</span>
                          </div>
                          <div className="text-xs text-ink-500 flex items-center gap-1.5">
                            {card.expMonth && card.expYear && (
                              <span className="tabular-nums-mono">
                                Exp {String(card.expMonth).padStart(2, '0')}/{String(card.expYear).slice(-2)}
                              </span>
                            )}
                            {card.isDefault && (
                              <>
                                {card.expMonth && card.expYear && <span aria-hidden="true">·</span>}
                                <span className="font-semibold text-tealbrand-700">Default</span>
                              </>
                            )}
                          </div>
                        </div>
                      </label>
                      <div className="flex items-center gap-3 shrink-0 pl-7 sm:pl-0">
                        {!card.isDefault && (
                          <button
                            type="button"
                            onClick={() => handleManageCard(card.id, 'set_default')}
                            disabled={Boolean(cardManageBusyId)}
                            className="text-xs font-semibold text-tealbrand-700 hover:underline min-h-[44px] px-1 disabled:opacity-50 whitespace-nowrap"
                          >
                            {busyDefault ? 'Saving…' : 'Make default'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleManageCard(card.id, 'remove')}
                          disabled={Boolean(cardManageBusyId)}
                          aria-label={`Remove card ending in ${card.last4}`}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-ink-500 hover:text-red-700 min-h-[44px] px-1 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{busyRemove ? 'Removing…' : 'Remove'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <p className="text-xs text-ink-600">
                Saved cards are only charged when you explicitly press Pay below — never automatically.
              </p>

              <button
                type="button"
                onClick={handlePayWithSavedCard}
                disabled={submitting || !selectedCardId}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-tealbrand-600 hover:bg-tealbrand-700 text-xs font-bold text-white disabled:opacity-50 min-h-[44px] whitespace-nowrap"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CreditCard className="h-4 w-4" aria-hidden="true" />}
                <span>{submitting ? 'Processing payment…' : `Pay ${formatRandFromMinor(effectiveSettlementMinor)} with Saved Card`}</span>
              </button>
            </div>
          )}

          {(savedCards.length === 0 || mode === 'new') && (
            <div className="space-y-3">
              {needsEmailInput && (
                <div className="space-y-1">
                  <label htmlFor="helper-wallet-settlement-email" className="block text-xs font-bold text-ink-800">
                    Receipt email address for Paystack
                  </label>
                  <input
                    id="helper-wallet-settlement-email"
                    type="email"
                    value={billingEmail}
                    onChange={(e) => setBillingEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full max-w-sm rounded-xl border border-border bg-surface px-3.5 py-2.5 text-sm text-ink-900 focus:outline-none focus:ring-2 focus:ring-tealbrand-600 min-h-[44px]"
                  />
                </div>
              )}

              <label className="flex items-center gap-2.5 text-xs font-medium text-ink-800 cursor-pointer min-h-[44px]">
                <input
                  type="checkbox"
                  checked={saveNewCard}
                  onChange={(e) => setSaveNewCard(e.target.checked)}
                  className="h-4 w-4 rounded border-border text-tealbrand-600 focus:ring-tealbrand-600"
                />
                <span>Save this card for future balance settlements (optional — never auto-debited)</span>
              </label>

              <button
                type="button"
                onClick={handlePayWithNewCard}
                disabled={submitting || (needsEmailInput && !billingEmail.trim())}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-tealbrand-600 hover:bg-tealbrand-700 text-xs font-bold text-white disabled:opacity-50 min-h-[44px] whitespace-nowrap"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CreditCard className="h-4 w-4" aria-hidden="true" />}
                <span>{submitting ? 'Opening Paystack…' : `Pay ${formatRandFromMinor(effectiveSettlementMinor)} with Paystack`}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!isNegative && savedCards.length > 0 && (
        <div className="pt-2 space-y-2">
          <div className="text-xs font-bold text-ink-700">Saved settlement cards</div>
          <div className="divide-y divide-border border-y border-border bg-surface">
            {savedCards.map((card) => {
              const busyRemove = cardManageBusyId === `${card.id}:remove`;
              return (
                <div key={card.id} className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                  <span className="font-semibold text-ink-800">
                    {card.brand || 'Card'} · <span className="tabular-nums-mono">•••• {card.last4}</span>
                    {card.isDefault ? ' · Default' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleManageCard(card.id, 'remove')}
                    disabled={Boolean(cardManageBusyId)}
                    className="inline-flex items-center gap-1 font-semibold text-ink-500 hover:text-red-700 min-h-[44px] px-1 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{busyRemove ? 'Removing…' : 'Remove'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
