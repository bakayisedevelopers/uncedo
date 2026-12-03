import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Info,
  MessageCircle,
  SlidersHorizontal,
} from 'lucide-react';
import {
  computeLocalNegotiatedBreakdown,
  previewHelperServiceAdjustmentApi,
  submitHelperServiceAdjustmentApi,
} from '../services/helperDataService';

const ALLOWED_STAGES = new Set(['arrived', 'work_started']);

function formatRand(amount, allowDecimals = false) {
  const numeric = Number(amount || 0);
  if (!Number.isFinite(numeric)) return 'R0';
  if (!allowDecimals || Number.isInteger(numeric)) {
    return `R${Math.round(numeric)}`;
  }
  return `R${numeric.toFixed(2)}`;
}

function getEffectiveOptionId(request = {}) {
  return String(
    request?.selectedOptionId
      || request?.requestPayload?.selectedOptionId
      || request?.pricingSnapshot?.selectedOptionId
      || '',
  )
    .trim()
    .toLowerCase();
}

function getEffectiveStructuredAnswers(request = {}) {
  const raw = request?.requestPayload?.structuredAnswers
    || request?.structuredAnswers
    || request?.pricingSnapshot?.structuredAnswers
    || {};
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
}

function getEffectiveServiceIds(request = {}) {
  const list = Array.isArray(request?.serviceIds) && request.serviceIds.length
    ? request.serviceIds
    : Array.isArray(request?.requestPayload?.serviceIds)
      ? request.requestPayload.serviceIds
      : [];
  return list.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean);
}

function getChoiceDependencyValues(option = {}) {
  const dep = option?.dependsOn;
  if (!dep?.questionId) return null;
  const expected = [
    ...(Array.isArray(dep.optionValues) ? dep.optionValues : []),
    dep.optionValue ?? '',
  ]
    .map((item) => String(item || '').trim().toLowerCase())
    .filter(Boolean);
  return {
    questionId: String(dep.questionId || '').trim(),
    expected,
  };
}

function isOptionChoiceVisible(option, answers = {}) {
  const rule = getChoiceDependencyValues(option);
  if (!rule) return true;
  const actualRaw = answers?.[rule.questionId];
  const actualList = Array.isArray(actualRaw)
    ? actualRaw.map((v) => String(v || '').trim().toLowerCase())
    : [String(actualRaw || '').trim().toLowerCase()];
  if (!rule.expected.length) return actualList.some(Boolean);
  return actualList.some((v) => rule.expected.includes(v));
}

export function OnSitePriceAdjustmentCard({ request, catalog = [] }) {
  const normalizedStatus = String(request?.status || '').trim().toLowerCase();
  const isStageAllowed = ALLOWED_STAGES.has(normalizedStatus);
  const requestId = request?.id || request?.requestId || '';

  const initialServiceIds = useMemo(() => getEffectiveServiceIds(request), [request]);
  const initialOptionId = useMemo(() => getEffectiveOptionId(request), [request]);
  const initialAnswers = useMemo(() => getEffectiveStructuredAnswers(request), [request]);
  const currentTotal = useMemo(
    () => Math.round(Number(request?.pricingSnapshot?.total || request?.totalAmount || 0)),
    [request?.pricingSnapshot?.total, request?.totalAmount],
  );
  const currentTravelFee = useMemo(
    () => Math.round(Number(request?.pricingSnapshot?.travelFee ?? 35)),
    [request?.pricingSnapshot?.travelFee],
  );
  const currentBookingFee = useMemo(
    () => Math.round(Number(request?.pricingSnapshot?.bookingFee ?? 0)),
    [request?.pricingSnapshot?.bookingFee],
  );

  const pendingProposal = request?.pendingPriceAdjustment || null;
  const pendingStatus = String(pendingProposal?.status || '').trim().toLowerCase();
  const pendingExpiresAtMs = Number(pendingProposal?.expiresAtMs || 0);
  const isPendingExpired = pendingStatus === 'awaiting_customer_confirmation'
    && pendingExpiresAtMs > 0
    && pendingExpiresAtMs <= Date.now();
  const isAwaitingCustomer = pendingStatus === 'awaiting_customer_confirmation' && !isPendingExpired;

  const [isEditorOpen, setIsEditorOpen] = useState(isAwaitingCustomer);
  const [editMode, setEditMode] = useState('price');
  const [selectedOptionId, setSelectedOptionId] = useState(initialOptionId);
  const [structuredAnswers, setStructuredAnswers] = useState(initialAnswers);
  const [negotiatedInput, setNegotiatedInput] = useState(currentTotal > 0 ? String(currentTotal) : '');
  const [serverPreview, setServerPreview] = useState(null);
  const [scopedQuestions, setScopedQuestions] = useState([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submittingAction, setSubmittingAction] = useState('');
  const [feedbackError, setFeedbackError] = useState('');
  const [feedbackNotice, setFeedbackNotice] = useState('');

  const previewDebounceRef = useRef(null);

  const primaryCatalogEntry = useMemo(() => {
    if (!Array.isArray(catalog) || !catalog.length) return null;
    const pkgId = String(request?.selectedPackageId || request?.requestPayload?.selectedPackageId || '')
      .trim()
      .toLowerCase();
    const candidates = [pkgId, ...initialServiceIds].filter(Boolean);
    for (const id of candidates) {
      const match = catalog.find((entry) => String(entry?.id || '').trim().toLowerCase() === id);
      if (match) return match;
    }
    return null;
  }, [catalog, initialServiceIds, request?.requestPayload?.selectedPackageId, request?.selectedPackageId]);

  const availableOptions = useMemo(
    () => (Array.isArray(primaryCatalogEntry?.options) ? primaryCatalogEntry.options : []),
    [primaryCatalogEntry?.options],
  );

  useEffect(() => {
    setSelectedOptionId(initialOptionId);
    setStructuredAnswers(initialAnswers);
    setNegotiatedInput(currentTotal > 0 ? String(currentTotal) : '');
    setServerPreview(null);
  }, [requestId, initialOptionId, currentTotal]);

  useEffect(() => {
    if (isAwaitingCustomer) {
      setIsEditorOpen(true);
    }
  }, [isAwaitingCustomer]);

  const runPreview = useCallback(
    async ({
      nextOptionId = selectedOptionId,
      nextAnswers = structuredAnswers,
      nextTotal = negotiatedInput,
    } = {}) => {
      if (!requestId || !isStageAllowed) return;
      setPreviewLoading(true);
      setFeedbackError('');
      try {
        const payload = await previewHelperServiceAdjustmentApi({
          requestId,
          serviceIds: initialServiceIds,
          selectedPackageId: request?.selectedPackageId || request?.requestPayload?.selectedPackageId || '',
          selectedOptionId: nextOptionId,
          structuredAnswers: nextAnswers,
          negotiatedTotal: nextTotal && Number(nextTotal) > 0 ? Number(nextTotal) : undefined,
        });
        if (payload?.preview) {
          setServerPreview(payload.preview);
        }
        if (Array.isArray(payload?.questions)) {
          setScopedQuestions(payload.questions);
        }
      } catch (error) {
        setFeedbackError(error?.message || 'Unable to recalculate quote right now.');
      } finally {
        setPreviewLoading(false);
      }
    },
    [
      initialServiceIds,
      isStageAllowed,
      negotiatedInput,
      request?.requestPayload?.selectedPackageId,
      request?.selectedPackageId,
      requestId,
      selectedOptionId,
      structuredAnswers,
    ],
  );

  useEffect(() => {
    if (!isEditorOpen || !isStageAllowed) return undefined;
    if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current);
    previewDebounceRef.current = setTimeout(() => {
      runPreview({
        nextOptionId: selectedOptionId,
        nextAnswers: structuredAnswers,
        nextTotal: negotiatedInput,
      });
    }, 280);
    return () => {
      if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current);
    };
  }, [isEditorOpen, isStageAllowed, selectedOptionId, structuredAnswers, runPreview]);

  if (!request || !isStageAllowed) {
    return null;
  }

  const referenceSystemTotal = Number(serverPreview?.recalculatedSystemTotal || currentTotal || 0);
  const travelFee = Number(serverPreview?.travelFee ?? currentTravelFee);
  const bookingFee = Number(serverPreview?.bookingFee ?? currentBookingFee);
  const numericEnteredTotal = Number(String(negotiatedInput || '').replace(/[^0-9.]/g, ''));
  const hasValidNumericTotal = Number.isFinite(numericEnteredTotal) && numericEnteredTotal > 0;

  const liveBreakdown = computeLocalNegotiatedBreakdown({
    negotiatedTotal: hasValidNumericTotal ? numericEnteredTotal : 0,
    travelFeeAmount: travelFee,
    bookingFeeAmount: bookingFee,
    referenceSystemTotal,
  });

  const missingRequiredIds = Array.isArray(serverPreview?.missingQuestionIds)
    ? serverPreview.missingQuestionIds
    : [];
  const canAgree = Boolean(
    hasValidNumericTotal
      && liveBreakdown.meetsMinimumFloor
      && missingRequiredIds.length === 0
      && !previewLoading
      && !submittingAction,
  );

  const handleSelectOption = (optionId) => {
    const cleanId = String(optionId || '').trim().toLowerCase();
    setSelectedOptionId(cleanId);
    setFeedbackError('');
    setFeedbackNotice('');
  };

  const handleSetAnswer = (questionId, value) => {
    setStructuredAnswers((current) => ({ ...current, [questionId]: value }));
    setFeedbackError('');
    setFeedbackNotice('');
  };

  const handleToggleMultiAnswer = (questionId, optionValue) => {
    setStructuredAnswers((current) => {
      const existing = Array.isArray(current[questionId])
        ? current[questionId]
        : current[questionId]
          ? [String(current[questionId])]
          : [];
      const exists = existing.some((item) => String(item).toLowerCase() === String(optionValue).toLowerCase());
      const nextValues = exists
        ? existing.filter((item) => String(item).toLowerCase() !== String(optionValue).toLowerCase())
        : [...existing, optionValue];
      return { ...current, [questionId]: nextValues };
    });
    setFeedbackError('');
    setFeedbackNotice('');
  };

  const handleMatchSystemPrice = () => {
    if (referenceSystemTotal > 0) {
      setNegotiatedInput(String(Math.round(referenceSystemTotal)));
      setFeedbackError('');
    }
  };

  const handleAgree = async () => {
    if (!canAgree) return;
    setSubmittingAction('agree');
    setFeedbackError('');
    setFeedbackNotice('');
    try {
      const response = await submitHelperServiceAdjustmentApi({
        requestId,
        action: 'agree',
        serviceIds: initialServiceIds,
        selectedPackageId: request?.selectedPackageId || request?.requestPayload?.selectedPackageId || '',
        selectedOptionId,
        structuredAnswers,
        negotiatedTotal: Math.round(numericEnteredTotal),
      });
      const waStatus = response?.whatsappDelivery?.status || '';
      setFeedbackNotice(
        waStatus === 'sent'
          ? `WhatsApp confirmation sent to ${request.customerName || 'customer'}. Waiting for them to confirm R${Math.round(numericEnteredTotal)}.`
          : `Price proposal of R${Math.round(numericEnteredTotal)} sent. Customer can confirm via their Uncedo notification or WhatsApp.`,
      );
    } catch (error) {
      setFeedbackError(error?.message || 'Unable to send price confirmation right now.');
    } finally {
      setSubmittingAction('');
    }
  };

  const handleNotAgreed = async () => {
    setSubmittingAction('disagree');
    setFeedbackError('');
    setFeedbackNotice('');
    try {
      await submitHelperServiceAdjustmentApi({
        requestId,
        action: 'disagree',
      });
      setSelectedOptionId(initialOptionId);
      setStructuredAnswers(initialAnswers);
      setNegotiatedInput(currentTotal > 0 ? String(currentTotal) : '');
      setEditMode('price');
      setFeedbackNotice(
        `Original quote (R${Math.round(currentTotal)}) remains locked. Proceed as originally booked or cancel if needed.`,
      );
    } catch (error) {
      setFeedbackError(error?.message || 'Unable to reset price proposal right now.');
    } finally {
      setSubmittingAction('');
    }
  };

  const handleResendPrompt = async () => {
    if (!pendingProposal) return;
    setSubmittingAction('agree');
    setFeedbackError('');
    setFeedbackNotice('');
    try {
      const response = await submitHelperServiceAdjustmentApi({
        requestId,
        action: 'agree',
        serviceIds: pendingProposal.proposedSelection?.serviceIds || initialServiceIds,
        selectedPackageId: pendingProposal.proposedSelection?.selectedPackageId || '',
        selectedOptionId: pendingProposal.proposedSelection?.selectedOptionId || selectedOptionId,
        structuredAnswers: pendingProposal.proposedSelection?.structuredAnswers || structuredAnswers,
        negotiatedTotal: pendingProposal.negotiatedTotal,
      });
      const waStatus = response?.whatsappDelivery?.status || '';
      setFeedbackNotice(
        waStatus === 'sent'
          ? 'Confirmation message resent to the customer on WhatsApp.'
          : 'Confirmation notification refreshed for the customer.',
      );
    } catch (error) {
      setFeedbackError(error?.message || 'Unable to resend confirmation right now.');
    } finally {
      setSubmittingAction('');
    }
  };

  return (
    <div className="min-w-0 w-full bg-surface rounded-xl border border-border p-5 sm:p-6 space-y-4 overflow-hidden">
      <button
        type="button"
        onClick={() => setIsEditorOpen((prev) => !prev)}
        className="w-full flex items-center justify-between gap-3 text-left min-h-[44px]"
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="h-9 w-9 rounded-lg bg-tealbrand-50 border border-tealbrand-200 text-tealbrand-700 flex items-center justify-center shrink-0">
            <SlidersHorizontal className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-sm font-bold text-ink-900">
              On-site service &amp; price adjustment
            </h2>
            <p className="text-xs text-ink-500">
              Change option, add details, or agree on a custom total
            </p>
          </div>
        </div>
        {isEditorOpen ? (
          <ChevronUp className="h-5 w-5 text-tealbrand-700 shrink-0" />
        ) : (
          <ChevronDown className="h-5 w-5 text-tealbrand-700 shrink-0" />
        )}
      </button>

      {normalizedStatus === 'arrived' && (
        <div className="rounded-lg border border-tealbrand-200 bg-tealbrand-50/50 px-3.5 py-2.5 text-xs text-tealbrand-900">
          Verify the customer&apos;s 6-digit arrival PIN first before finalizing any on-site negotiation.
        </div>
      )}

      {isAwaitingCustomer && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
          <div className="flex items-center gap-2 text-amber-900">
            <Clock className="h-4 w-4 shrink-0" />
            <span className="text-xs font-bold">Waiting for customer WhatsApp confirmation</span>
          </div>
          <p className="text-xs text-amber-900 leading-relaxed">
            Proposed total: <strong>{formatRand(pendingProposal.negotiatedTotal)}</strong>
            {pendingProposal.proposedSelection?.selectedOptionTitle
              ? ` (${pendingProposal.proposedSelection.selectedOptionTitle})`
              : ''}
            . Original quote ({formatRand(pendingProposal.previousLockedTotal || currentTotal)}) stays locked until they confirm.
          </p>
          {pendingProposal.whatsappDelivery?.status === 'out_of_window' && (
            <p className="text-[11px] italic text-amber-800">
              WhatsApp 24-hour session window is closed; an in-app confirmation prompt was also sent to the customer.
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={Boolean(submittingAction)}
              onClick={handleResendPrompt}
              className="w-full py-2.5 px-3 rounded-lg border border-border bg-white hover:bg-well text-xs font-semibold text-ink-800 min-h-[42px] disabled:opacity-50"
            >
              {submittingAction === 'agree' ? 'Sending…' : 'Resend prompt'}
            </button>
            <button
              type="button"
              disabled={Boolean(submittingAction)}
              onClick={handleNotAgreed}
              className="w-full py-2.5 px-3 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-700 min-h-[42px] disabled:opacity-50"
            >
              {submittingAction === 'disagree' ? 'Resetting…' : 'Price not agreed'}
            </button>
          </div>
        </div>
      )}

      {isPendingExpired && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
          The previous price proposal expired before confirmation. Original quote ({formatRand(currentTotal)}) remains locked — you can submit a new adjustment below if needed.
        </div>
      )}

      {pendingStatus === 'confirmed' && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 flex items-center gap-2 text-xs font-semibold text-emerald-900">
          <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
          <span>
            Customer confirmed final price: {formatRand(pendingProposal.negotiatedTotal)}. Locked for billing.
          </span>
        </div>
      )}

      {pendingStatus === 'declined' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 flex items-center gap-2 text-xs font-medium text-amber-900">
          <Info className="h-4 w-4 text-amber-700 shrink-0" />
          <span>
            Customer declined the last change. Original quote ({formatRand(currentTotal)}) remains active.
          </span>
        </div>
      )}

      {isEditorOpen && !isAwaitingCustomer && (
        <div className="space-y-4 pt-1">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setEditMode('price')}
              className={`py-2.5 px-3 rounded-lg border text-xs font-bold transition-colors min-h-[42px] ${
                editMode === 'price'
                  ? 'border-tealbrand-600 bg-tealbrand-50 text-tealbrand-800'
                  : 'border-border bg-well/60 text-ink-600 hover:bg-well'
              }`}
            >
              Negotiate price
            </button>
            <button
              type="button"
              onClick={() => setEditMode('details')}
              className={`py-2.5 px-3 rounded-lg border text-xs font-bold transition-colors min-h-[42px] ${
                editMode === 'details'
                  ? 'border-tealbrand-600 bg-tealbrand-50 text-tealbrand-800'
                  : 'border-border bg-well/60 text-ink-600 hover:bg-well'
              }`}
            >
              Change option / details
            </button>
          </div>

          {editMode === 'details' && (
            <div className="space-y-4">
              {availableOptions.length > 0 && (
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-ink-800">Service option</label>
                  <div className="flex flex-wrap gap-2">
                    {availableOptions.map((option) => {
                      const optId = String(option.id || '').trim().toLowerCase();
                      const active = optId === selectedOptionId;
                      return (
                        <button
                          type="button"
                          key={optId}
                          onClick={() => handleSelectOption(optId)}
                          className={`px-3 py-2 rounded-lg border text-left transition-colors min-h-[42px] ${
                            active
                              ? 'border-tealbrand-600 bg-tealbrand-50 text-tealbrand-900 font-bold'
                              : 'border-border bg-white text-ink-800 hover:bg-well/50 font-semibold'
                          }`}
                        >
                          <div className="text-xs">{option.title || optId}</div>
                          {Number(option.price || 0) > 0 && (
                            <div className="text-[11px] tabular-nums-mono text-ink-500">
                              {formatRand(option.price)}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {scopedQuestions.map((question) => {
                const qId = String(question.id || '');
                const answerType = String(question.answerType || 'text').toLowerCase();
                const currentAnswer = structuredAnswers?.[qId];
                const isMissing = missingRequiredIds.includes(qId);
                const visibleChoices = (Array.isArray(question.options) ? question.options : [])
                  .filter((opt) => isOptionChoiceVisible(opt, structuredAnswers));

                return (
                  <div key={qId} className="space-y-1.5">
                    <label className="block text-xs font-bold text-ink-800">
                      {question.prompt || question.label || qId}
                      {question.required ? ' *' : ''}
                    </label>

                    {answerType === 'enum' && visibleChoices.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {visibleChoices.map((choice) => {
                          const choiceValue = String(choice.value || choice.id || '');
                          const isMulti = question.multiSelect === true || Array.isArray(currentAnswer);
                          const selected = isMulti
                            ? (Array.isArray(currentAnswer) ? currentAnswer : []).some(
                                (item) => String(item).toLowerCase() === choiceValue.toLowerCase(),
                              )
                            : String(currentAnswer || '').toLowerCase() === choiceValue.toLowerCase();
                          return (
                            <button
                              type="button"
                              key={choiceValue}
                              onClick={() => (
                                isMulti
                                  ? handleToggleMultiAnswer(qId, choiceValue)
                                  : handleSetAnswer(qId, choiceValue)
                              )}
                              className={`px-3 py-2 rounded-lg border text-xs font-semibold min-h-[40px] ${
                                selected
                                  ? 'border-tealbrand-600 bg-tealbrand-600 text-white'
                                  : 'border-border bg-white text-ink-800 hover:bg-well/50'
                              }`}
                            >
                              {choice.label || choiceValue}
                            </button>
                          );
                        })}
                      </div>
                    ) : answerType === 'boolean' ? (
                      <div className="flex flex-wrap gap-2">
                        {['yes', 'no'].map((val) => {
                          const selected = String(currentAnswer || '').toLowerCase() === val;
                          return (
                            <button
                              type="button"
                              key={val}
                              onClick={() => handleSetAnswer(qId, val)}
                              className={`px-3.5 py-2 rounded-lg border text-xs font-semibold min-h-[40px] ${
                                selected
                                  ? 'border-tealbrand-600 bg-tealbrand-600 text-white'
                                  : 'border-border bg-white text-ink-800 hover:bg-well/50'
                              }`}
                            >
                              {val === 'yes' ? 'Yes' : 'No'}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <input
                        type={answerType === 'number' ? 'number' : 'text'}
                        value={Array.isArray(currentAnswer) ? currentAnswer.join(', ') : String(currentAnswer ?? '')}
                        onChange={(e) => handleSetAnswer(qId, e.target.value)}
                        placeholder={question.placeholder || 'Enter updated detail'}
                        className={`w-full px-3 py-2.5 rounded-lg border bg-white text-sm text-ink-900 focus:outline-none focus:border-tealbrand-700 min-h-[42px] ${
                          isMissing ? 'border-red-400' : 'border-border'
                        }`}
                      />
                    )}
                    {isMissing && (
                      <p className="text-xs font-semibold text-red-700">Required for recalculated price</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* System Quote Summary */}
          <div className="rounded-xl border border-border bg-well/50 p-3.5 grid grid-cols-2 divide-x divide-border">
            <div className="pr-3 space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-ink-500">Original quote</div>
              <div className="tabular-nums-mono text-lg font-extrabold text-ink-900">
                {formatRand(currentTotal)}
              </div>
            </div>
            <div className="pl-3 space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-ink-500">
                Recalculated system price
              </div>
              <div className="tabular-nums-mono text-lg font-extrabold text-tealbrand-700">
                {previewLoading ? 'Calculating…' : formatRand(referenceSystemTotal)}
              </div>
            </div>
          </div>

          {/* Negotiated Price Input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="helpers-web-negotiated-total" className="text-xs font-bold text-ink-800">
                Total customer pays (ZAR)
              </label>
              {referenceSystemTotal > 0 && (
                <button
                  type="button"
                  onClick={handleMatchSystemPrice}
                  className="px-2.5 py-1 rounded-md bg-tealbrand-50 hover:bg-tealbrand-100 text-xs font-bold text-tealbrand-800"
                >
                  Use {formatRand(referenceSystemTotal)}
                </button>
              )}
            </div>
            <p className="text-xs text-ink-500">
              Includes travel fee, booking fee, Uncedo share, and your helper payout.
            </p>
            <div
              className={`flex items-center rounded-xl border bg-white px-3.5 min-h-[48px] ${
                hasValidNumericTotal && !liveBreakdown.meetsMinimumFloor
                  ? 'border-red-500'
                  : 'border-border focus-within:border-tealbrand-700'
              }`}
            >
              <span className="text-lg font-extrabold text-tealbrand-700 mr-2">R</span>
              <input
                id="helpers-web-negotiated-total"
                type="text"
                inputMode="numeric"
                value={negotiatedInput}
                onChange={(e) => {
                  setNegotiatedInput(e.target.value.replace(/[^0-9]/g, ''));
                  setFeedbackError('');
                  setFeedbackNotice('');
                }}
                placeholder={String(Math.round(referenceSystemTotal || currentTotal || 0))}
                className="w-full bg-transparent py-2 text-lg font-extrabold text-ink-900 tabular-nums-mono focus:outline-none"
              />
            </div>
            <div className="text-xs font-semibold text-ink-500">
              Minimum allowed (50% floor): {formatRand(liveBreakdown.minAllowedTotal)}
            </div>
            {hasValidNumericTotal && !liveBreakdown.meetsMinimumFloor && (
              <p className="text-xs font-bold text-red-700">
                Negotiated price cannot drop below {formatRand(liveBreakdown.minAllowedTotal)} (50% of{' '}
                {formatRand(referenceSystemTotal)}).
              </p>
            )}
          </div>

          {/* Live Earnings Breakdown */}
          <div className="rounded-xl border border-border bg-well/50 p-4 space-y-2 text-xs">
            <div className="font-bold text-ink-900">Payout breakdown on negotiated price</div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">Customer total</span>
              <span className="tabular-nums-mono font-semibold text-ink-900">
                {formatRand(liveBreakdown.customerChargeAmount)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">Travel fee (100% yours)</span>
              <span className="tabular-nums-mono font-semibold text-ink-900">
                {formatRand(liveBreakdown.travelAmount, true)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">Uncedo booking fee</span>
              <span className="tabular-nums-mono font-semibold text-ink-900">
                {formatRand(liveBreakdown.bookingFeeAmount, true)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">Labor pool after travel &amp; booking</span>
              <span className="tabular-nums-mono font-semibold text-ink-900">
                {formatRand(liveBreakdown.laborAmount, true)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">Your labor share (75%)</span>
              <span className="tabular-nums-mono font-semibold text-ink-900">
                {formatRand(liveBreakdown.helperLaborAmount, true)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">Uncedo total share (25% + booking fee)</span>
              <span className="tabular-nums-mono font-semibold text-ink-900">
                {formatRand(liveBreakdown.platformAmount, true)}
              </span>
            </div>
            <div className="border-t border-border pt-2 flex items-center justify-between gap-2">
              <span className="font-bold text-ink-900">Total you will earn</span>
              <span className="tabular-nums-mono text-base font-extrabold text-tealbrand-700">
                {formatRand(liveBreakdown.helperAmount, true)}
              </span>
            </div>
          </div>

          {feedbackError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
              {feedbackError}
            </div>
          )}
          {feedbackNotice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900">
              {feedbackNotice}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={Boolean(submittingAction)}
              onClick={handleNotAgreed}
              className="w-full py-3 px-4 rounded-lg border border-border bg-white hover:bg-well text-xs font-bold text-ink-800 min-h-[44px] disabled:opacity-50"
            >
              {submittingAction === 'disagree' ? 'Resetting…' : 'Price not agreed'}
            </button>
            <button
              type="button"
              disabled={!canAgree}
              onClick={handleAgree}
              className="w-full py-3 px-4 rounded-lg bg-tealbrand-600 hover:bg-tealbrand-700 text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 min-h-[44px] disabled:opacity-50"
            >
              <MessageCircle className="h-4 w-4 shrink-0" />
              <span>{submittingAction === 'agree' ? 'Sending…' : 'Price agreed'}</span>
            </button>
          </div>
        </div>
      )}

      {feedbackError && (!isEditorOpen || isAwaitingCustomer) && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
          {feedbackError}
        </div>
      )}
      {feedbackNotice && (!isEditorOpen || isAwaitingCustomer) && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900">
          {feedbackNotice}
        </div>
      )}
    </div>
  );
}
