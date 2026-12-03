import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  computeLocalNegotiatedBreakdown,
  previewHelperServiceAdjustment,
  submitHelperServiceAdjustment,
} from '../../services/serviceRequestService';
import { colors } from '../../theme/colors';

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
  ).trim().toLowerCase();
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
  ].map((item) => String(item || '').trim().toLowerCase()).filter(Boolean);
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

export function OnSitePriceAdjustmentCard({
  request,
  serviceCatalog = [],
  autoExpand = false,
}) {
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
  const isAwaitingCustomer = pendingStatus === 'awaiting_customer_confirmation';

  const [isEditorOpen, setIsEditorOpen] = useState(autoExpand || isAwaitingCustomer);
  const [editMode, setEditMode] = useState('price'); // 'price' | 'details'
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
    if (!Array.isArray(serviceCatalog) || !serviceCatalog.length) return null;
    const pkgId = String(request?.selectedPackageId || request?.requestPayload?.selectedPackageId || '').trim().toLowerCase();
    const candidates = [pkgId, ...initialServiceIds].filter(Boolean);
    for (const id of candidates) {
      const match = serviceCatalog.find((entry) => String(entry?.id || '').trim().toLowerCase() === id);
      if (match) return match;
    }
    return null;
  }, [initialServiceIds, request?.requestPayload?.selectedPackageId, request?.selectedPackageId, serviceCatalog]);

  const availableOptions = useMemo(
    () => (Array.isArray(primaryCatalogEntry?.options) ? primaryCatalogEntry.options : []),
    [primaryCatalogEntry?.options],
  );

  useEffect(() => {
    if (autoExpand) {
      setIsEditorOpen(true);
    }
  }, [autoExpand]);

  useEffect(() => {
    setSelectedOptionId(initialOptionId);
    setStructuredAnswers(initialAnswers);
    setNegotiatedInput(currentTotal > 0 ? String(currentTotal) : '');
    setServerPreview(null);
  }, [requestId, initialOptionId, currentTotal]);

  const runPreview = useCallback(async ({
    nextOptionId = selectedOptionId,
    nextAnswers = structuredAnswers,
    nextTotal = negotiatedInput,
  } = {}) => {
    if (!requestId || !isStageAllowed) return;
    setPreviewLoading(true);
    setFeedbackError('');
    try {
      const payload = await previewHelperServiceAdjustment({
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
  }, [initialServiceIds, isStageAllowed, negotiatedInput, request?.requestPayload?.selectedPackageId, request?.selectedPackageId, requestId, selectedOptionId, structuredAnswers]);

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
  }, [isEditorOpen, isStageAllowed, selectedOptionId, structuredAnswers]);

  if (!request || !isStageAllowed) {
    return null;
  }

  const referenceSystemTotal = Number(
    serverPreview?.recalculatedSystemTotal
    || currentTotal
    || 0,
  );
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
    runPreview({ nextOptionId: cleanId, nextAnswers: structuredAnswers, nextTotal: negotiatedInput });
  };

  const handleSetAnswer = (questionId, value) => {
    setStructuredAnswers((current) => {
      const next = { ...current, [questionId]: value };
      return next;
    });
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
      const response = await submitHelperServiceAdjustment({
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
      await submitHelperServiceAdjustment({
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
      const response = await submitHelperServiceAdjustment({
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
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        onPress={() => setIsEditorOpen((prev) => !prev)}
        style={styles.headerRow}
      >
        <View style={styles.headerLeft}>
          <View style={styles.headerIcon}>
            <Ionicons color={colors.brandDark} name="swap-horizontal-outline" size={18} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.headerTitle}>On-site service & price adjustment</Text>
            <Text style={styles.headerSubtitle}>
              Change option, add details, or agree on a custom total
            </Text>
          </View>
        </View>
        <Ionicons
          color={colors.brandDark}
          name={isEditorOpen ? 'chevron-up' : 'chevron-down'}
          size={20}
        />
      </Pressable>

      {isAwaitingCustomer ? (
        <View style={styles.awaitingBox}>
          <View style={styles.awaitingHeader}>
            <Ionicons color={colors.warning} name="time-outline" size={18} />
            <Text style={styles.awaitingTitle}>Waiting for customer WhatsApp confirmation</Text>
          </View>
          <Text style={styles.awaitingCopy}>
            {`Proposed total: ${formatRand(pendingProposal.negotiatedTotal)}${pendingProposal.proposedSelection?.selectedOptionTitle ? ` (${pendingProposal.proposedSelection.selectedOptionTitle})` : ''}. Original quote (${formatRand(pendingProposal.previousLockedTotal || currentTotal)}) stays locked until they confirm.`}
          </Text>
          {pendingProposal.whatsappDelivery?.status === 'out_of_window' ? (
            <Text style={styles.awaitingNote}>
              WhatsApp 24-hour session window is closed; an in-app confirmation prompt was also sent to the customer.
            </Text>
          ) : null}
          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              disabled={Boolean(submittingAction)}
              onPress={handleResendPrompt}
              style={[styles.secondaryBtn, Boolean(submittingAction) && styles.disabledBtn]}
            >
              <Text style={styles.secondaryBtnText}>
                {submittingAction === 'agree' ? 'Sending...' : 'Resend prompt'}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={Boolean(submittingAction)}
              onPress={handleNotAgreed}
              style={[styles.dangerOutlineBtn, Boolean(submittingAction) && styles.disabledBtn]}
            >
              <Text style={styles.dangerOutlineBtnText}>
                {submittingAction === 'disagree' ? 'Resetting...' : 'Price not agreed'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {pendingStatus === 'confirmed' ? (
        <View style={styles.confirmedBanner}>
          <Ionicons color={colors.success} name="checkmark-circle" size={18} />
          <Text style={styles.confirmedText}>
            {`Customer confirmed final price: ${formatRand(pendingProposal.negotiatedTotal)}. Locked for billing.`}
          </Text>
        </View>
      ) : null}

      {pendingStatus === 'declined' ? (
        <View style={styles.declinedBanner}>
          <Ionicons color={colors.warning} name="information-circle-outline" size={18} />
          <Text style={styles.declinedText}>
            {`Customer declined the last change. Original quote (${formatRand(currentTotal)}) remains active.`}
          </Text>
        </View>
      ) : null}

      {isEditorOpen && !isAwaitingCustomer ? (
        <View style={styles.bodyWrap}>
          {/* Mode selector */}
          <View style={styles.modeRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setEditMode('price')}
              style={[styles.modePill, editMode === 'price' && styles.modePillActive]}
            >
              <Text style={[styles.modePillText, editMode === 'price' && styles.modePillTextActive]}>
                Negotiate price
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setEditMode('details')}
              style={[styles.modePill, editMode === 'details' && styles.modePillActive]}
            >
              <Text style={[styles.modePillText, editMode === 'details' && styles.modePillTextActive]}>
                Change option / details
              </Text>
            </Pressable>
          </View>

          {editMode === 'details' ? (
            <View style={styles.detailsSection}>
              {availableOptions.length > 0 ? (
                <View style={styles.fieldBlock}>
                  <Text style={styles.fieldLabel}>Service option</Text>
                  <View style={styles.chipWrap}>
                    {availableOptions.map((option) => {
                      const optId = String(option.id || '').trim().toLowerCase();
                      const active = optId === selectedOptionId;
                      return (
                        <Pressable
                          accessibilityRole="button"
                          key={optId}
                          onPress={() => handleSelectOption(optId)}
                          style={[styles.optionChip, active && styles.optionChipActive]}
                        >
                          <Text style={[styles.optionChipTitle, active && styles.optionChipTitleActive]}>
                            {option.title || optId}
                          </Text>
                          {Number(option.price || 0) > 0 ? (
                            <Text style={[styles.optionChipPrice, active && styles.optionChipTitleActive]}>
                              {formatRand(option.price)}
                            </Text>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {scopedQuestions.map((question) => {
                const qId = String(question.id || '');
                const answerType = String(question.answerType || 'text').toLowerCase();
                const currentAnswer = structuredAnswers?.[qId];
                const isMissing = missingRequiredIds.includes(qId);
                const visibleChoices = (Array.isArray(question.options) ? question.options : [])
                  .filter((opt) => isOptionChoiceVisible(opt, structuredAnswers));

                return (
                  <View key={qId} style={styles.fieldBlock}>
                    <Text style={styles.fieldLabel}>
                      {question.prompt || question.label || qId}
                      {question.required ? ' *' : ''}
                    </Text>

                    {answerType === 'enum' && visibleChoices.length > 0 ? (
                      <View style={styles.chipWrap}>
                        {visibleChoices.map((choice) => {
                          const choiceValue = String(choice.value || choice.id || '');
                          const isMulti = question.multiSelect === true || Array.isArray(currentAnswer);
                          const selected = isMulti
                            ? (Array.isArray(currentAnswer) ? currentAnswer : []).some(
                                (item) => String(item).toLowerCase() === choiceValue.toLowerCase(),
                              )
                            : String(currentAnswer || '').toLowerCase() === choiceValue.toLowerCase();
                          return (
                            <Pressable
                              accessibilityRole="button"
                              key={choiceValue}
                              onPress={() => (
                                isMulti
                                  ? handleToggleMultiAnswer(qId, choiceValue)
                                  : handleSetAnswer(qId, choiceValue)
                              )}
                              style={[styles.answerChip, selected && styles.answerChipActive]}
                            >
                              <Text style={[styles.answerChipText, selected && styles.answerChipTextActive]}>
                                {choice.label || choiceValue}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : answerType === 'boolean' ? (
                      <View style={styles.chipWrap}>
                        {['yes', 'no'].map((val) => {
                          const selected = String(currentAnswer || '').toLowerCase() === val;
                          return (
                            <Pressable
                              accessibilityRole="button"
                              key={val}
                              onPress={() => handleSetAnswer(qId, val)}
                              style={[styles.answerChip, selected && styles.answerChipActive]}
                            >
                              <Text style={[styles.answerChipText, selected && styles.answerChipTextActive]}>
                                {val === 'yes' ? 'Yes' : 'No'}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : (
                      <TextInput
                        keyboardType={answerType === 'number' ? 'numeric' : 'default'}
                        onChangeText={(text) => handleSetAnswer(qId, text)}
                        placeholder={question.placeholder || 'Enter updated detail'}
                        placeholderTextColor={colors.muted}
                        style={[styles.textInput, isMissing && styles.inputError]}
                        value={Array.isArray(currentAnswer) ? currentAnswer.join(', ') : String(currentAnswer ?? '')}
                      />
                    )}
                    {isMissing ? (
                      <Text style={styles.inlineErrorText}>Required for recalculated price</Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}

          {/* Customer-facing System Quote Card */}
          <View style={styles.quoteSummaryBox}>
            <View style={styles.quoteSummaryCol}>
              <Text style={styles.quoteSummaryLabel}>Original quote</Text>
              <Text style={styles.quoteSummaryValue}>{formatRand(currentTotal)}</Text>
            </View>
            <View style={styles.quoteSummaryDivider} />
            <View style={styles.quoteSummaryCol}>
              <Text style={styles.quoteSummaryLabel}>Recalculated system price</Text>
              <View style={styles.quoteValueRow}>
                {previewLoading ? (
                  <ActivityIndicator color={colors.brandDark} size="small" />
                ) : (
                  <Text style={[styles.quoteSummaryValue, styles.quoteSummaryHighlight]}>
                    {formatRand(referenceSystemTotal)}
                  </Text>
                )}
              </View>
            </View>
          </View>

          {/* Inclusive Customer Negotiated Price Input */}
          <View style={styles.fieldBlock}>
            <View style={styles.inputLabelRow}>
              <Text style={styles.fieldLabel}>Total customer pays (ZAR)</Text>
              {referenceSystemTotal > 0 ? (
                <Pressable accessibilityRole="button" onPress={handleMatchSystemPrice} style={styles.quickFillBtn}>
                  <Text style={styles.quickFillText}>{`Use ${formatRand(referenceSystemTotal)}`}</Text>
                </Pressable>
              ) : null}
            </View>
            <Text style={styles.helperHint}>
              Includes travel fee, booking fee, Uncedo share, and your helper payout.
            </Text>
            <View style={[
              styles.currencyInputWrap,
              hasValidNumericTotal && !liveBreakdown.meetsMinimumFloor && styles.inputError,
            ]}>
              <Text style={styles.currencyPrefix}>R</Text>
              <TextInput
                keyboardType="numeric"
                onChangeText={(val) => {
                  setNegotiatedInput(val.replace(/[^0-9]/g, ''));
                  setFeedbackError('');
                  setFeedbackNotice('');
                }}
                placeholder={String(Math.round(referenceSystemTotal || currentTotal || 0))}
                placeholderTextColor={colors.muted}
                style={styles.currencyInput}
                value={negotiatedInput}
              />
            </View>
            <View style={styles.floorRow}>
              <Text style={styles.floorLabel}>
                {`Minimum allowed (50% floor): ${formatRand(liveBreakdown.minAllowedTotal)}`}
              </Text>
            </View>
            {hasValidNumericTotal && !liveBreakdown.meetsMinimumFloor ? (
              <Text style={styles.inlineErrorText}>
                {`Negotiated price cannot drop below ${formatRand(liveBreakdown.minAllowedTotal)} (50% of ${formatRand(referenceSystemTotal)}).`}
              </Text>
            ) : null}
          </View>

          {/* Live Helper Earnings Breakdown */}
          <View style={styles.breakdownBox}>
            <Text style={styles.breakdownHeading}>Payout breakdown on negotiated price</Text>
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownLabel}>Customer total</Text>
              <Text style={styles.breakdownValue}>{formatRand(liveBreakdown.customerChargeAmount)}</Text>
            </View>
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownLabel}>Travel fee (100% yours)</Text>
              <Text style={styles.breakdownValue}>{formatRand(liveBreakdown.travelAmount, true)}</Text>
            </View>
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownLabel}>Uncedo booking fee</Text>
              <Text style={styles.breakdownValue}>{formatRand(liveBreakdown.bookingFeeAmount, true)}</Text>
            </View>
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownLabel}>Labor pool after travel & booking</Text>
              <Text style={styles.breakdownValue}>{formatRand(liveBreakdown.laborAmount, true)}</Text>
            </View>
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownLabel}>Your labor share (75%)</Text>
              <Text style={styles.breakdownValue}>{formatRand(liveBreakdown.helperLaborAmount, true)}</Text>
            </View>
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownLabel}>Uncedo total share (25% + booking fee)</Text>
              <Text style={styles.breakdownValue}>{formatRand(liveBreakdown.platformAmount, true)}</Text>
            </View>
            <View style={styles.breakdownDivider} />
            <View style={styles.breakdownRow}>
              <Text style={styles.breakdownTotalLabel}>Total you will earn</Text>
              <Text style={styles.breakdownTotalValue}>{formatRand(liveBreakdown.helperAmount, true)}</Text>
            </View>
          </View>

          {feedbackError ? <Text style={styles.errorBannerText}>{feedbackError}</Text> : null}
          {feedbackNotice ? <Text style={styles.noticeBannerText}>{feedbackNotice}</Text> : null}

          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              disabled={Boolean(submittingAction)}
              onPress={handleNotAgreed}
              style={[styles.secondaryBtn, Boolean(submittingAction) && styles.disabledBtn]}
            >
              <Text style={styles.secondaryBtnText}>
                {submittingAction === 'disagree' ? 'Resetting...' : 'Price not agreed'}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!canAgree}
              onPress={handleAgree}
              style={[styles.primaryBtn, !canAgree && styles.disabledBtn]}
            >
              <Ionicons color="#ffffff" name="logo-whatsapp" size={16} />
              <Text style={styles.primaryBtnText}>
                {submittingAction === 'agree' ? 'Sending...' : 'Price agreed'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {feedbackError && (!isEditorOpen || isAwaitingCustomer) ? (
        <Text style={styles.errorBannerText}>{feedbackError}</Text>
      ) : null}
      {feedbackNotice && (!isEditorOpen || isAwaitingCustomer) ? (
        <Text style={styles.noticeBannerText}>{feedbackNotice}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 28,
    borderWidth: 1,
    gap: 14,
    padding: 18,
  },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: 10,
  },
  headerLeft: {
    alignItems: 'center',
    flex: 1,
    flexDirection: 'row',
    gap: 10,
  },
  headerIcon: {
    alignItems: 'center',
    backgroundColor: colors.brandSoft,
    borderRadius: 12,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  headerTextWrap: {
    flex: 1,
    gap: 2,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '900',
  },
  headerSubtitle: {
    color: colors.muted,
    fontSize: 12,
  },
  awaitingBox: {
    backgroundColor: '#fef3c7',
    borderColor: '#fcd34d',
    borderRadius: 18,
    borderWidth: 1,
    gap: 8,
    padding: 14,
  },
  awaitingHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  awaitingTitle: {
    color: '#92400e',
    flex: 1,
    fontSize: 14,
    fontWeight: '900',
  },
  awaitingCopy: {
    color: '#78350f',
    fontSize: 13,
    lineHeight: 19,
  },
  awaitingNote: {
    color: '#92400e',
    fontSize: 12,
    fontStyle: 'italic',
    lineHeight: 17,
  },
  confirmedBanner: {
    alignItems: 'center',
    backgroundColor: '#dcfce7',
    borderColor: '#86efac',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    padding: 12,
  },
  confirmedText: {
    color: '#166534',
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  declinedBanner: {
    alignItems: 'center',
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    padding: 12,
  },
  declinedText: {
    color: '#92400e',
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  bodyWrap: {
    gap: 14,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modePill: {
    alignItems: 'center',
    backgroundColor: colors.surfaceMuted,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  modePillActive: {
    backgroundColor: colors.brandSoft,
    borderColor: colors.brand,
  },
  modePillText: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },
  modePillTextActive: {
    color: colors.brandDark,
  },
  detailsSection: {
    gap: 12,
  },
  fieldBlock: {
    gap: 6,
  },
  fieldLabel: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '800',
  },
  inputLabelRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  quickFillBtn: {
    backgroundColor: colors.brandSoft,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  quickFillText: {
    color: colors.brandDark,
    fontSize: 12,
    fontWeight: '800',
  },
  helperHint: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  optionChip: {
    backgroundColor: '#ffffff',
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    gap: 2,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  optionChipActive: {
    backgroundColor: colors.brandSoft,
    borderColor: colors.brand,
  },
  optionChipTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  optionChipTitleActive: {
    color: colors.brandDark,
    fontWeight: '900',
  },
  optionChipPrice: {
    color: colors.muted,
    fontSize: 11,
    fontWeight: '700',
  },
  answerChip: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  answerChipActive: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  answerChipText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  answerChipTextActive: {
    color: '#ffffff',
    fontWeight: '800',
  },
  textInput: {
    backgroundColor: '#ffffff',
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    color: colors.text,
    fontSize: 14,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  quoteSummaryBox: {
    alignItems: 'center',
    backgroundColor: colors.surfaceMuted,
    borderColor: colors.border,
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: 'row',
    padding: 14,
  },
  quoteSummaryCol: {
    flex: 1,
    gap: 4,
  },
  quoteSummaryDivider: {
    backgroundColor: colors.border,
    height: '80%',
    marginHorizontal: 12,
    width: 1,
  },
  quoteSummaryLabel: {
    color: colors.muted,
    fontSize: 11,
    fontWeight: '800',
    textTransform: 'uppercase',
  },
  quoteValueRow: {
    alignItems: 'center',
    flexDirection: 'row',
    minHeight: 28,
  },
  quoteSummaryValue: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '900',
  },
  quoteSummaryHighlight: {
    color: colors.brandDark,
  },
  currencyInputWrap: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: colors.border,
    borderRadius: 16,
    borderWidth: 1.5,
    flexDirection: 'row',
    minHeight: 52,
    paddingHorizontal: 14,
  },
  currencyPrefix: {
    color: colors.brandDark,
    fontSize: 20,
    fontWeight: '900',
    marginRight: 6,
  },
  currencyInput: {
    color: colors.text,
    flex: 1,
    fontSize: 20,
    fontWeight: '900',
    paddingVertical: 8,
  },
  inputError: {
    borderColor: colors.danger,
  },
  floorRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  floorLabel: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  inlineErrorText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 17,
  },
  breakdownBox: {
    backgroundColor: colors.surfaceMuted,
    borderColor: colors.border,
    borderRadius: 18,
    borderWidth: 1,
    gap: 8,
    padding: 14,
  },
  breakdownHeading: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '900',
    marginBottom: 2,
  },
  breakdownRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
  },
  breakdownLabel: {
    color: colors.muted,
    flex: 1,
    fontSize: 13,
  },
  breakdownValue: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  breakdownDivider: {
    backgroundColor: colors.border,
    height: 1,
    marginVertical: 4,
  },
  breakdownTotalLabel: {
    color: colors.text,
    flex: 1,
    fontSize: 15,
    fontWeight: '900',
  },
  breakdownTotalValue: {
    color: colors.success,
    fontSize: 17,
    fontWeight: '900',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  primaryBtn: {
    alignItems: 'center',
    backgroundColor: colors.brand,
    borderRadius: 16,
    flex: 1,
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
  },
  primaryBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  secondaryBtn: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: colors.border,
    borderRadius: 16,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  dangerOutlineBtn: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: '#fca5a5',
    borderRadius: 16,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
  },
  dangerOutlineBtnText: {
    color: colors.danger,
    fontSize: 14,
    fontWeight: '800',
  },
  disabledBtn: {
    opacity: 0.5,
  },
  errorBannerText: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  noticeBannerText: {
    color: colors.success,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
});
