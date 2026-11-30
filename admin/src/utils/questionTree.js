function cleanId(value = '') {
  return String(value || '').trim();
}

export function getQuestionNodeKey(question = {}, index = 0) {
  return cleanId(question?.draftKey) || cleanId(question?.id) || `question_idx_${index}`;
}

export function getQuestionDependencyParentId(question = {}) {
  return cleanId(
    question?.dependencyRule?.dependsOnQuestionId
    || question?.dependsOn?.questionId
    || '',
  );
}

export function getPreferredDefaultTriggerValues(parentQuestion = null) {
  const options = Array.isArray(parentQuestion?.options) ? parentQuestion.options : [];
  const yesOption = options.find((opt) => {
    const val = cleanId(opt?.value).toLowerCase();
    const label = cleanId(opt?.label).toLowerCase();
    return val === 'yes' || label === 'yes';
  });
  if (yesOption) {
    const slug = cleanId(yesOption.value) || 'yes';
    return [slug];
  }
  return [];
}

export function buildQuestionTree(questions = []) {
  const list = Array.isArray(questions) ? questions : [];
  const nodes = list.map((question, arrayIndex) => ({
    key: getQuestionNodeKey(question, arrayIndex),
    id: cleanId(question?.id),
    question,
    arrayIndex,
    parentKey: null,
    parentQuestion: null,
    depth: 0,
    hierarchyNumber: '',
    directChildCount: 0,
    totalDescendantCount: 0,
    children: [],
  }));

  const nodeById = new Map();
  const nodeByKey = new Map();
  nodes.forEach((node) => {
    nodeByKey.set(node.key, node);
    if (node.id && !nodeById.has(node.id)) {
      nodeById.set(node.id, node);
    }
  });

  const createsCycle = (childNode, candidateParentNode) => {
    let cursor = candidateParentNode;
    const seen = new Set([childNode.key]);
    while (cursor) {
      if (seen.has(cursor.key)) return true;
      seen.add(cursor.key);
      cursor = cursor.parentKey ? nodeByKey.get(cursor.parentKey) || null : null;
    }
    return false;
  };

  const roots = [];
  nodes.forEach((node) => {
    const parentId = getQuestionDependencyParentId(node.question);
    const parentNode = parentId ? nodeById.get(parentId) || null : null;
    if (parentNode && parentNode.key !== node.key && !createsCycle(node, parentNode)) {
      node.parentKey = parentNode.key;
      node.parentQuestion = parentNode.question;
      parentNode.children.push(node);
    } else {
      roots.push(node);
    }
  });

  const finalizeNode = (node, depth, prefixNumber) => {
    node.depth = depth;
    node.hierarchyNumber = prefixNumber;
    node.directChildCount = node.children.length;
    let descendantSum = node.children.length;
    node.children.forEach((child, childIndex) => {
      finalizeNode(child, depth + 1, `${prefixNumber}.${childIndex + 1}`);
      descendantSum += child.totalDescendantCount;
    });
    node.totalDescendantCount = descendantSum;
  };

  roots.forEach((rootNode, rootIndex) => {
    finalizeNode(rootNode, 0, `${rootIndex + 1}`);
  });

  return roots;
}

export function unlinkDirectDependentsOfQuestion(removedQuestionId, questions = []) {
  const targetId = cleanId(removedQuestionId);
  const list = Array.isArray(questions) ? questions : [];
  return list
    .filter((question) => cleanId(question?.id) !== targetId)
    .map((question) => {
      if (!targetId || getQuestionDependencyParentId(question) !== targetId) {
        return question;
      }
      return {
        ...question,
        type: question?.type === 'standard' ? 'standard' : 'option-specific',
        dependencyRule: {
          dependsOnQuestionId: '',
          dependsOnOptionValue: '',
          dependsOnOptionValues: [],
        },
      };
    });
}

function slugText(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function extractDependencyTriggerValues(question = {}) {
  const depRule = question?.dependencyRule && typeof question.dependencyRule === 'object'
    ? question.dependencyRule
    : null;
  const legacyDependsOn = question?.dependsOn && typeof question.dependsOn === 'object'
    ? question.dependsOn
    : null;
  const rawList = [
    ...(Array.isArray(depRule?.dependsOnOptionValues) ? depRule.dependsOnOptionValues : []),
    ...(Array.isArray(legacyDependsOn?.optionValues) ? legacyDependsOn.optionValues : []),
    ...(depRule?.dependsOnOptionValue ? [depRule.dependsOnOptionValue] : []),
    ...(legacyDependsOn?.optionValue ? [legacyDependsOn.optionValue] : []),
  ];
  const seen = new Set();
  const values = [];
  rawList.forEach((entry) => {
    const clean = cleanId(entry);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    values.push(clean);
  });
  return values;
}

export function enforceExclusiveServiceOptionQuestions(options = [], allowedQuestionIds = null) {
  const list = Array.isArray(options) ? options : [];
  const claimedIds = new Set();
  return list.map((option) => {
    if (option?.requiresNoOptionSpecificQuestions) {
      return {
        ...option,
        selectedQuestionIds: [],
      };
    }
    const nextIds = [];
    const rawIds = Array.isArray(option?.selectedQuestionIds) ? option.selectedQuestionIds : [];
    rawIds.forEach((rawId) => {
      const id = cleanId(rawId);
      if (!id) return;
      if (allowedQuestionIds && !allowedQuestionIds.has(id)) return;
      if (claimedIds.has(id)) return;
      claimedIds.add(id);
      nextIds.push(id);
    });
    return {
      ...option,
      selectedQuestionIds: nextIds,
    };
  });
}

function isUsableContextImageUrl(url = '') {
  const clean = cleanId(url);
  return /^data:image\//i.test(clean) || /^https:\/\//i.test(clean);
}

export function buildQuestionImageGenerationContext({
  question = null,
  allQuestions = [],
  serviceOptions = [],
  resolveImageUrl = (url) => url,
  excludeImageUrls = [],
  maxContextImages = 3,
} = {}) {
  const list = Array.isArray(allQuestions) ? allQuestions : [];
  const optionsList = Array.isArray(serviceOptions) ? serviceOptions : [];
  const byId = new Map();
  list.forEach((item) => {
    const id = cleanId(item?.id);
    if (id && !byId.has(id)) {
      byId.set(id, item);
    }
  });

  const targetQuestion = (cleanId(question?.id) && byId.get(cleanId(question.id))) || question || {};
  const rawSteps = [];
  const visitedIds = new Set(cleanId(targetQuestion?.id) ? [cleanId(targetQuestion.id)] : []);
  let cursor = targetQuestion;
  let topQuestion = targetQuestion;

  while (cursor) {
    const parentId = getQuestionDependencyParentId(cursor);
    if (!parentId || visitedIds.has(parentId)) break;
    const parentQuestion = byId.get(parentId);
    if (!parentQuestion) break;
    visitedIds.add(parentId);

    const triggerValues = extractDependencyTriggerValues(cursor);
    const parentOptions = Array.isArray(parentQuestion.options) ? parentQuestion.options : [];
    const matchedLabels = [];
    const matchedPictures = [];

    if (triggerValues.length > 0 && parentOptions.length > 0) {
      const triggerLower = new Set(triggerValues.map((val) => val.toLowerCase()));
      const triggerSlugs = new Set(triggerValues.map((val) => slugText(val)).filter(Boolean));
      const matchedOptIndexes = new Set();

      parentOptions.forEach((opt, optIdx) => {
        const rawVal = cleanId(opt?.value);
        const rawLabel = cleanId(opt?.label);
        const optSlug = slugText(rawVal || rawLabel || `option_${optIdx + 1}`);
        const matches = (rawVal && triggerLower.has(rawVal.toLowerCase()))
          || (rawLabel && triggerLower.has(rawLabel.toLowerCase()))
          || (optSlug && triggerSlugs.has(optSlug));
        if (!matches) return;
        matchedOptIndexes.add(optIdx);
        const displayLabel = rawLabel || rawVal || `Option ${optIdx + 1}`;
        matchedLabels.push(displayLabel);
        const resolvedPic = cleanId(resolveImageUrl(opt?.imageUrl || opt?.imageUri || ''));
        if (isUsableContextImageUrl(resolvedPic)) {
          matchedPictures.push({
            label: `Parent choice "${displayLabel}" for "${cleanId(parentQuestion.prompt) || parentQuestion.id}"`,
            sourceType: 'parent_option',
            rawUrl: resolvedPic,
          });
        }
      });

      if (matchedOptIndexes.size === 0) {
        matchedLabels.push(...triggerValues);
      }
    } else if (triggerValues.length > 0) {
      matchedLabels.push(...triggerValues);
    }

    rawSteps.push({
      questionId: cleanId(parentQuestion.id),
      questionPrompt: cleanId(parentQuestion.prompt) || cleanId(parentQuestion.id),
      selectedAnswers: matchedLabels,
      optionPictures: matchedPictures,
    });

    topQuestion = parentQuestion;
    cursor = parentQuestion;
  }

  const topQuestionId = cleanId(topQuestion?.id);
  const isTopStandard = cleanId(topQuestion?.type).toLowerCase() === 'standard';
  const matchedServiceOption = !isTopStandard && topQuestionId
    ? optionsList.find((opt) => (
      !opt?.requiresNoOptionSpecificQuestions
      && Array.isArray(opt?.selectedQuestionIds)
      && opt.selectedQuestionIds.some((qid) => cleanId(qid) === topQuestionId)
    )) || null
    : null;

  const serviceOption = matchedServiceOption
    ? {
        id: cleanId(matchedServiceOption.id),
        title: cleanId(matchedServiceOption.title),
        description: cleanId(matchedServiceOption.description),
      }
    : null;

  const excludedSet = new Set(
    (Array.isArray(excludeImageUrls) ? excludeImageUrls : [])
      .map((url) => cleanId(url))
      .filter(Boolean),
  );
  const seenUrls = new Set();
  const contextImages = [];
  const cap = Math.max(0, Number(maxContextImages) || 3);

  const tryAddContextImage = ({ label, sourceType, rawUrl }) => {
    if (contextImages.length >= cap) return;
    const cleanUrl = cleanId(rawUrl);
    if (!isUsableContextImageUrl(cleanUrl)) return;
    if (excludedSet.has(cleanUrl) || seenUrls.has(cleanUrl)) return;
    seenUrls.add(cleanUrl);
    const isData = /^data:image\//i.test(cleanUrl);
    contextImages.push({
      label: cleanId(label),
      sourceType: cleanId(sourceType),
      imageDataUrl: isData ? cleanUrl : '',
      imageUrl: isData ? '' : cleanUrl,
    });
  };

  // Prioritize immediate parent option picture(s), then top linked Service Option picture,
  // then earlier ancestor option pictures along the dependency chain.
  if (rawSteps[0]?.optionPictures?.length) {
    rawSteps[0].optionPictures.forEach(tryAddContextImage);
  }
  if (matchedServiceOption) {
    const resolvedOptionPic = cleanId(resolveImageUrl(matchedServiceOption.imageUrl || ''));
    tryAddContextImage({
      label: `Service Option "${cleanId(matchedServiceOption.title) || cleanId(matchedServiceOption.id)}"`,
      sourceType: 'service_option',
      rawUrl: resolvedOptionPic,
    });
  }
  rawSteps.slice(1).forEach((step) => {
    (step.optionPictures || []).forEach(tryAddContextImage);
  });

  const contextChain = [...rawSteps].reverse().map((step) => ({
    questionId: step.questionId,
    questionPrompt: step.questionPrompt,
    selectedAnswers: step.selectedAnswers,
  }));

  return {
    serviceOption,
    contextChain,
    contextImages,
  };
}

const LOGISTICS_FEED_QUESTION_IDS = new Set([
  'service_address_target',
  'service_address',
  'timing_preference',
  'scheduled_for_text',
  'travel_distance_km',
  'special_instructions',
  'notes',
  'additional_notes',
  'customer_notes',
]);

export function buildQuestionFeedCopyContext({
  question = null,
  allQuestions = [],
  serviceOptions = [],
  serviceOption = null,
} = {}) {
  const list = Array.isArray(allQuestions) ? allQuestions : [];
  const optionsList = Array.isArray(serviceOptions) ? serviceOptions : [];

  const formatQuestionSummary = (q) => ({
    id: cleanId(q?.id),
    prompt: cleanId(q?.prompt) || cleanId(q?.label) || cleanId(q?.id),
    type: getQuestionDependencyParentId(q)
      ? 'dependent'
      : (cleanId(q?.type).toLowerCase() === 'standard' ? 'standard' : 'option-specific'),
    answerType: cleanId(q?.answerType).toLowerCase() || 'enum',
    options: (Array.isArray(q?.options) ? q.options : [])
      .map((opt) => ({
        value: cleanId(opt?.value),
        label: cleanId(opt?.label) || cleanId(opt?.value),
      }))
      .filter((opt) => opt.label || opt.value),
  });

  if (!question) {
    const precedingQuestions = list
      .filter((q) => (
        q
        && q.enabled !== false
        && !getQuestionDependencyParentId(q)
        && cleanId(q.type).toLowerCase() === 'standard'
        && !LOGISTICS_FEED_QUESTION_IDS.has(cleanId(q.id).toLowerCase())
      ))
      .map(formatQuestionSummary);

    return {
      serviceOption: serviceOption
        ? {
            id: cleanId(serviceOption.id),
            title: cleanId(serviceOption.title),
            description: cleanId(serviceOption.description),
            price: Number(serviceOption.price || 0),
          }
        : null,
      dependencyChain: [],
      precedingQuestions,
    };
  }

  const imageCtx = buildQuestionImageGenerationContext({
    question,
    allQuestions: list,
    serviceOptions: optionsList,
    maxContextImages: 0,
  });

  const resolvedServiceOption = serviceOption
    ? {
        id: cleanId(serviceOption.id),
        title: cleanId(serviceOption.title),
        description: cleanId(serviceOption.description),
        price: Number(serviceOption.price || 0),
      }
    : (imageCtx.serviceOption
      ? {
          ...imageCtx.serviceOption,
          price: Number(
            optionsList.find((opt) => cleanId(opt?.id) === imageCtx.serviceOption.id)?.price || 0,
          ),
        }
      : null);

  const matchedOptionObj = resolvedServiceOption?.id
    ? optionsList.find((opt) => cleanId(opt?.id) === resolvedServiceOption.id) || null
    : null;
  const linkedRootIds = new Set(
    (Array.isArray(matchedOptionObj?.selectedQuestionIds) ? matchedOptionObj.selectedQuestionIds : [])
      .map((id) => cleanId(id))
      .filter(Boolean),
  );

  const targetKey = cleanId(question?.draftKey);
  const targetId = cleanId(question?.id);
  const targetIndex = list.findIndex((item) => (
    (targetKey && cleanId(item?.draftKey) === targetKey)
    || (targetId && cleanId(item?.id) === targetId)
  ));

  const dependencyIds = new Set(
    (imageCtx.contextChain || []).map((step) => cleanId(step.questionId)).filter(Boolean),
  );
  if (targetId) dependencyIds.add(targetId);

  const byId = new Map();
  list.forEach((item) => {
    const id = cleanId(item?.id);
    if (id && !byId.has(id)) byId.set(id, item);
  });

  const isOwnedByOptionScope = (candidate) => {
    const cType = cleanId(candidate?.type).toLowerCase();
    const depId = getQuestionDependencyParentId(candidate);
    if (!depId && cType === 'standard') return true;
    if (!matchedOptionObj || matchedOptionObj.requiresNoOptionSpecificQuestions) return false;
    let cur = candidate;
    const seen = new Set();
    while (cur) {
      const cid = cleanId(cur.id);
      if (!cid || seen.has(cid)) break;
      seen.add(cid);
      const parentId = getQuestionDependencyParentId(cur);
      if (!parentId) {
        return cleanId(cur.type).toLowerCase() === 'standard' || linkedRootIds.has(cid);
      }
      cur = byId.get(parentId) || null;
    }
    return false;
  };

  const upperBound = targetIndex >= 0 ? targetIndex : list.length;
  const precedingQuestions = list
    .slice(0, upperBound)
    .filter((candidate) => {
      if (!candidate || candidate.enabled === false) return false;
      const cid = cleanId(candidate.id);
      if (targetKey && cleanId(candidate.draftKey) === targetKey) return false;
      if (cid && dependencyIds.has(cid)) return false;
      if (cid && LOGISTICS_FEED_QUESTION_IDS.has(cid.toLowerCase())) return false;
      return isOwnedByOptionScope(candidate);
    })
    .map(formatQuestionSummary);

  return {
    serviceOption: resolvedServiceOption,
    dependencyChain: imageCtx.contextChain || [],
    precedingQuestions,
  };
}

function createUniqueCopyId(baseId = '', usedIds = new Set(), suffixToken = '', fallbackPrefix = 'item') {
  const cleanBase = cleanId(baseId)
    .replace(/_copy_[a-z0-9_]+$/i, '')
    || fallbackPrefix;
  const rawToken = cleanId(suffixToken) || Date.now().toString().slice(-4);
  let candidate = `${cleanBase}_copy_${rawToken}`;
  let counter = 2;
  while (usedIds.has(candidate)) {
    candidate = `${cleanBase}_copy_${rawToken}_${counter}`;
    counter += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function defaultCreateDraftKey(prefix = 'draft') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function cloneQuestionSubtree({
  sourceQuestion = null,
  sourceIndex = -1,
  allQuestions = [],
  includeDependents = true,
  existingIds = null,
  createDraftKeyFn = defaultCreateDraftKey,
  suffixToken = '',
} = {}) {
  const list = Array.isArray(allQuestions) ? allQuestions : [];
  const resolvedIndex = sourceIndex >= 0 && sourceIndex < list.length
    ? sourceIndex
    : list.findIndex((item) => (
      (sourceQuestion?.draftKey && item?.draftKey === sourceQuestion.draftKey)
      || (cleanId(sourceQuestion?.id) && cleanId(item?.id) === cleanId(sourceQuestion.id))
    ));
  const source = sourceQuestion || (resolvedIndex >= 0 ? list[resolvedIndex] : null);
  if (!source) {
    return {
      clonedQuestions: [],
      rootClonedQuestion: null,
      idMap: new Map(),
      insertIndex: list.length,
    };
  }

  const usedIds = existingIds instanceof Set
    ? existingIds
    : new Set(list.map((q) => cleanId(q?.id)).filter(Boolean));

  const childrenByParentId = new Map();
  list.forEach((item, idx) => {
    const parentId = getQuestionDependencyParentId(item);
    if (!parentId) return;
    if (!childrenByParentId.has(parentId)) {
      childrenByParentId.set(parentId, []);
    }
    childrenByParentId.get(parentId).push({ question: item, arrayIndex: idx });
  });

  const collectedEntries = [];
  const visitedKeys = new Set();
  const rootKey = getQuestionNodeKey(source, resolvedIndex >= 0 ? resolvedIndex : 0);
  visitedKeys.add(rootKey);
  collectedEntries.push({ question: source, arrayIndex: resolvedIndex, isRoot: true });

  if (includeDependents) {
    const queue = [source];
    while (queue.length > 0) {
      const current = queue.shift();
      const currentId = cleanId(current?.id);
      if (!currentId) continue;
      const directChildren = childrenByParentId.get(currentId) || [];
      directChildren.forEach(({ question: child, arrayIndex: childIdx }) => {
        const childKey = getQuestionNodeKey(child, childIdx);
        if (visitedKeys.has(childKey)) return;
        visitedKeys.add(childKey);
        collectedEntries.push({ question: child, arrayIndex: childIdx, isRoot: false });
        queue.push(child);
      });
    }
  }

  const token = cleanId(suffixToken) || Date.now().toString().slice(-4);
  const idMap = new Map();
  const assignedIds = collectedEntries.map(({ question: q }) => {
    const oldId = cleanId(q?.id);
    const nextId = createUniqueCopyId(oldId || 'question', usedIds, token, 'question');
    if (oldId && !idMap.has(oldId)) {
      idMap.set(oldId, nextId);
    }
    return nextId;
  });

  const makeKey = typeof createDraftKeyFn === 'function' ? createDraftKeyFn : defaultCreateDraftKey;

  const clonedQuestions = collectedEntries.map(({ question: q, isRoot }, entryIdx) => {
    const cloned = structuredClone(q);
    const newId = assignedIds[entryIdx];
    const oldParentId = getQuestionDependencyParentId(q);
    const remappedParentId = oldParentId && idMap.has(oldParentId) ? idMap.get(oldParentId) : oldParentId;
    const rawPrompt = String(q?.prompt || q?.label || '').trim();

    let nextDependencyRule = cloned.dependencyRule && typeof cloned.dependencyRule === 'object'
      ? { ...cloned.dependencyRule }
      : cloned.dependencyRule;

    if (remappedParentId && oldParentId && remappedParentId !== oldParentId) {
      nextDependencyRule = {
        ...(nextDependencyRule && typeof nextDependencyRule === 'object' ? nextDependencyRule : {}),
        dependsOnQuestionId: remappedParentId,
      };
      if (cloned.dependsOn && typeof cloned.dependsOn === 'object') {
        cloned.dependsOn = {
          ...cloned.dependsOn,
          questionId: remappedParentId,
        };
      }
    }

    return {
      ...cloned,
      draftKey: makeKey('question'),
      id: newId,
      prompt: isRoot ? `${rawPrompt || 'Question'} (Copy)` : rawPrompt,
      dependencyRule: nextDependencyRule,
      options: (Array.isArray(q?.options) ? q.options : []).map((opt) => ({
        ...structuredClone(opt),
        draftKey: makeKey('option'),
      })),
    };
  });

  const validIndices = collectedEntries
    .map((entry) => entry.arrayIndex)
    .filter((idx) => Number.isInteger(idx) && idx >= 0);
  const insertIndex = validIndices.length > 0 ? Math.max(...validIndices) + 1 : list.length;

  return {
    clonedQuestions,
    rootClonedQuestion: clonedQuestions[0] || null,
    idMap,
    insertIndex,
  };
}

export function duplicateServiceOptionWithQuestions({
  sourceOption = null,
  allOptions = [],
  allQuestions = [],
  includeQuestions = false,
  createDraftKeyFn = defaultCreateDraftKey,
  suffixToken = '',
} = {}) {
  if (!sourceOption) {
    return {
      duplicatedOption: null,
      appendedQuestions: [],
    };
  }

  const makeKey = typeof createDraftKeyFn === 'function' ? createDraftKeyFn : defaultCreateDraftKey;
  const token = cleanId(suffixToken) || Date.now().toString().slice(-4);
  const usedOptionIds = new Set(
    (Array.isArray(allOptions) ? allOptions : [])
      .map((opt) => cleanId(opt?.id))
      .filter(Boolean),
  );
  const newOptionId = createUniqueCopyId(sourceOption.id || 'option', usedOptionIds, token, 'option');
  const clonedBase = structuredClone(sourceOption);

  const rawSelectedIds = Array.isArray(sourceOption.selectedQuestionIds)
    ? sourceOption.selectedQuestionIds.map((id) => cleanId(id)).filter(Boolean)
    : [];

  if (!includeQuestions || sourceOption.requiresNoOptionSpecificQuestions || rawSelectedIds.length === 0) {
    return {
      duplicatedOption: {
        ...clonedBase,
        draftKey: makeKey('service_option'),
        id: newOptionId,
        title: `${String(sourceOption.title || 'Option').trim()} (Copy)`,
        selectedQuestionIds: [],
      },
      appendedQuestions: [],
    };
  }

  const questionList = Array.isArray(allQuestions) ? allQuestions : [];
  const usedQuestionIds = new Set(
    questionList.map((q) => cleanId(q?.id)).filter(Boolean),
  );
  const clonedIdByOldId = new Map();
  const appendedQuestions = [];
  const nextSelectedQuestionIds = [];

  rawSelectedIds.forEach((qid) => {
    if (clonedIdByOldId.has(qid)) {
      nextSelectedQuestionIds.push(clonedIdByOldId.get(qid));
      return;
    }

    const sourceIndex = questionList.findIndex((q) => cleanId(q?.id) === qid);
    if (sourceIndex < 0) return;

    const { clonedQuestions, rootClonedQuestion, idMap } = cloneQuestionSubtree({
      sourceQuestion: questionList[sourceIndex],
      sourceIndex,
      allQuestions: questionList,
      includeDependents: true,
      existingIds: usedQuestionIds,
      createDraftKeyFn: makeKey,
      suffixToken: token,
    });

    idMap.forEach((nextId, oldId) => {
      if (!clonedIdByOldId.has(oldId)) {
        clonedIdByOldId.set(oldId, nextId);
      }
    });

    if (clonedQuestions.length > 0) {
      appendedQuestions.push(...clonedQuestions);
    }
    if (rootClonedQuestion?.id) {
      nextSelectedQuestionIds.push(rootClonedQuestion.id);
    }
  });

  return {
    duplicatedOption: {
      ...clonedBase,
      draftKey: makeKey('service_option'),
      id: newOptionId,
      title: `${String(sourceOption.title || 'Option').trim()} (Copy)`,
      selectedQuestionIds: nextSelectedQuestionIds,
    },
    appendedQuestions,
  };
}

