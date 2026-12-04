'use strict';

const {
  createApiKeyGeminiClient,
  createVertexGeminiClient,
  generateApiKeyGeminiContent,
  generateVertexGeminiContent,
  geminiResponseText,
} = require('./whatsapp/vertexGemini');

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const ALLOWED_TARGET_TYPES = new Set([
  'service_option',
  'question_option_single',
  'question_option_batch',
]);

const FEED_COPY_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      description: 'Generated natural-language Reels feed title and description for each requested target option.',
      items: {
        type: 'OBJECT',
        properties: {
          optionKey: {
            type: 'STRING',
            description: 'Exact optionKey echoed back from the input targetOptions list.',
          },
          feedTitle: {
            type: 'STRING',
            description: 'Short, natural-language Reels card title (3-7 words, no question marks or bullet separators).',
          },
          feedDescription: {
            type: 'STRING',
            description: '1-2 concise, warm natural-language sentences describing the specific variation for customers.',
          },
          requiredTools: {
            type: 'ARRAY',
            description: 'Concise list of reusable tools and equipment the helper must bring to perform this exact variation (e.g. ["Curling machine", "Rat-tail comb"]).',
            items: { type: 'STRING' },
          },
          requiredConsumables: {
            type: 'ARRAY',
            description: 'Concise list of consumables or materials depleted during this exact variation (e.g. ["Pink hairpiece", "Edge control gel"]).',
            items: { type: 'STRING' },
          },
        },
        required: ['optionKey', 'feedTitle', 'feedDescription', 'requiredTools', 'requiredConsumables'],
      },
    },
  },
  required: ['items'],
};

function cleanText(value = '', maxLength = 400) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanKitList(value = [], maxItems = 12) {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,;]+/)
      : [];
  const seen = new Set();
  const items = [];
  for (const entry of source) {
    const cleaned = cleanText(entry, 80);
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    items.push(cleaned);
    if (items.length >= maxItems) break;
  }
  return items;
}

function sanitizeFeedCopyPayload(input = {}) {
  const rawType = cleanText(input?.targetType || '', 40).toLowerCase();
  if (!ALLOWED_TARGET_TYPES.has(rawType)) {
    throw new Error('Invalid feed copy targetType.');
  }

  const serviceContext = {
    serviceId: cleanText(input?.serviceContext?.serviceId || '', 80),
    label: cleanText(input?.serviceContext?.label || '', 120),
    promptLabel: cleanText(input?.serviceContext?.promptLabel || '', 160),
    categoryId: cleanText(input?.serviceContext?.categoryId || '', 60),
    categoryName: cleanText(input?.serviceContext?.categoryName || '', 80),
    description: cleanText(input?.serviceContext?.description || '', 600),
  };

  const rawServiceOption = input?.serviceOptionContext && typeof input.serviceOptionContext === 'object'
    ? input.serviceOptionContext
    : null;
  const serviceOptionContext = rawServiceOption && (rawServiceOption.title || rawServiceOption.id)
    ? {
        id: cleanText(rawServiceOption.id || '', 80),
        title: cleanText(rawServiceOption.title || '', 120),
        description: cleanText(rawServiceOption.description || '', 300),
        price: Number.isFinite(Number(rawServiceOption.price)) ? Number(rawServiceOption.price) : 0,
      }
    : null;

  const dependencyChain = (Array.isArray(input?.dependencyChain) ? input.dependencyChain : [])
    .slice(0, 10)
    .map((step) => ({
      questionId: cleanText(step?.questionId || '', 80),
      questionPrompt: cleanText(step?.questionPrompt || step?.prompt || '', 220),
      selectedAnswers: (Array.isArray(step?.selectedAnswers) ? step.selectedAnswers : [])
        .map((ans) => cleanText(ans, 100))
        .filter(Boolean)
        .slice(0, 10),
    }))
    .filter((step) => step.questionPrompt || step.questionId);

  const precedingQuestions = (Array.isArray(input?.precedingQuestions) ? input.precedingQuestions : [])
    .slice(0, 15)
    .map((q) => ({
      id: cleanText(q?.id || '', 80),
      prompt: cleanText(q?.prompt || '', 220),
      type: cleanText(q?.type || '', 40),
      answerType: cleanText(q?.answerType || 'enum', 20),
      options: (Array.isArray(q?.options) ? q.options : [])
        .map((opt) => cleanText(typeof opt === 'string' ? opt : (opt?.label || opt?.value || ''), 80))
        .filter(Boolean)
        .slice(0, 12),
    }))
    .filter((q) => q.prompt || q.id);

  const rawTargetQuestion = input?.targetQuestion && typeof input.targetQuestion === 'object'
    ? input.targetQuestion
    : null;
  const targetQuestion = rawTargetQuestion && (rawTargetQuestion.prompt || rawTargetQuestion.id)
    ? {
        id: cleanText(rawTargetQuestion.id || '', 80),
        prompt: cleanText(rawTargetQuestion.prompt || '', 220),
        type: cleanText(rawTargetQuestion.type || '', 40),
        answerType: cleanText(rawTargetQuestion.answerType || 'enum', 20),
      }
    : null;

  let targetOptions = (Array.isArray(input?.targetOptions) ? input.targetOptions : [])
    .slice(0, 25)
    .map((opt, idx) => ({
      optionKey: cleanText(opt?.optionKey || opt?.draftKey || opt?.value || opt?.id || `opt_${idx}`, 100),
      value: cleanText(opt?.value || opt?.id || '', 80),
      label: cleanText(opt?.label || opt?.title || '', 120),
      description: cleanText(opt?.description || '', 280),
      pricingType: cleanText(opt?.pricingType || '', 20),
      priceAdder: Number.isFinite(Number(opt?.priceAdder)) ? Number(opt.priceAdder) : 0,
      factor: Number.isFinite(Number(opt?.factor)) ? Number(opt.factor) : 1,
    }))
    .filter((opt) => opt.optionKey && opt.label);

  if (rawType === 'service_option') {
    if (targetOptions.length === 0 && serviceOptionContext?.title) {
      targetOptions = [
        {
          optionKey: cleanText(serviceOptionContext.id || 'service_option', 100),
          value: serviceOptionContext.id,
          label: serviceOptionContext.title,
          description: serviceOptionContext.description,
          pricingType: 'base',
          priceAdder: serviceOptionContext.price,
          factor: 1,
        },
      ];
    }
    if (!targetOptions.length) {
      throw new Error('Enter a service option title before generating reel copy.');
    }
  } else {
    if (!targetQuestion?.prompt) {
      throw new Error('Enter a question prompt before generating reel copy.');
    }
    if (!targetOptions.length) {
      throw new Error('Add at least one labeled option before generating reel copy.');
    }
  }

  return {
    targetType: rawType,
    serviceContext,
    serviceOptionContext,
    dependencyChain,
    precedingQuestions,
    targetQuestion,
    targetOptions,
  };
}

function buildAdminFeedCopyPrompt(sanitizedInput = {}) {
  const {
    targetType,
    serviceContext,
    serviceOptionContext,
    dependencyChain,
    precedingQuestions,
    targetQuestion,
    targetOptions,
  } = sanitizedInput;

  return [
    'You are the Uncedo Marketplace Copywriter.',
    'Write natural, customer-friendly Titles and Descriptions for Uncedo\'s visual Reels service feed.',
    '',
    'GOAL:',
    '- Replace mechanical question/answer labels (e.g., "Brush Cut · Yes · Black" or "Dye? Color of dye: Black, Brush cut") with natural, fluent English that reads like a real storefront card.',
    '- Because raw question answers are hidden from the reel description, your description must smoothly weave in the relevant service, option, prior dependency choices, and target option so customers immediately understand what is included.',
    '',
    'STYLE & FORMATTING RULES:',
    '1. `feedTitle`:',
    '   - 3 to 7 words, Title Case, concise and appetizing (max 65 characters).',
    '   - Combine the service/option with the specific choice naturally (e.g. "Black-Dyed Brush Cut", "Natural Brush Cut", "Knotless Waist-Length Braids").',
    '   - If an option means declining an add-on (like "No" to "Do you want dye?"), highlight the clean base style naturally (e.g. "Natural Brush Cut (No Dye)" or "Classic Clean Brush Cut").',
    '   - NEVER include question marks, colons, bullets, middots (`·`), or question prompts.',
    '2. `feedDescription`:',
    '   - 1 to 2 short, warm, clear sentences (max 170 characters).',
    '   - Describe the complete variation naturally (e.g. "A crisp brush cut finished with rich black hair dye, styled neatly at your place.").',
    '   - If `dependencyChain` shows prior selected answers (for example: "Do you want dye?" -> "Yes"), merge that naturally with the current choice rather than repeating "Yes".',
    '   - If `precedingQuestions` lists earlier questions in the flow before this step, keep the copy consistent with those earlier steps without inventing unchosen answers or listing raw prompts.',
    '   - Do NOT include prices, R amounts, travel fees, or "WhatsApp" boilerplate.',
    '3. `requiredTools` & `requiredConsumables`:',
    '   - `requiredTools`: Practical reusable tools/equipment the helper must bring for THIS exact variation (e.g. ["Curling machine", "Rat-tail comb", "Blow dryer"]).',
    '   - `requiredConsumables`: Supplies/materials used up or tailored for THIS exact variation (e.g. ["Pink hairpiece", "Braiding gel", "Foil wraps"]).',
    '   - If an option adds or specifies a colour, style, or finish (e.g. Pink hairpiece, Curls, Blonde dye), include the exact variant item or tool in `requiredTools` / `requiredConsumables`.',
    '   - Use South African English (e.g. "hairpiece", "braiding gel"). Keep each item a concise noun phrase (2-5 words, max 12 items per list).',
    '4. `optionKey`:',
    '   - Return one item per entry in `targetOptions`, echoing each exact `optionKey`.',
    targetType === 'question_option_batch'
      ? '5. BATCH CONSISTENCY: Make sure sibling variations share a cohesive editorial tone while each clearly highlights what makes that specific option distinct.'
      : '',
    '',
    JSON.stringify({
      targetType,
      serviceContext,
      serviceOptionContext,
      dependencyChain,
      precedingQuestions,
      targetQuestion,
      targetOptions,
    }),
  ]
    .filter((line) => line !== '')
    .join('\n');
}

function parseJsonResponse(rawText = '') {
  const trimmed = String(rawText || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!trimmed) {
    throw new Error('AI returned an empty response.');
  }
  return JSON.parse(trimmed);
}

function sanitizeFeedCopyOutput(rawJson = {}, targetOptions = []) {
  const rawItems = Array.isArray(rawJson?.items) ? rawJson.items : [];
  if (!rawItems.length) {
    throw new Error('AI did not return any feed copy items.');
  }

  const byKey = new Map();
  rawItems.forEach((entry) => {
    const key = cleanText(entry?.optionKey || '', 100);
    if (key && !byKey.has(key)) {
      byKey.set(key, entry);
    }
  });

  const results = targetOptions.map((target, index) => {
    const matched = byKey.get(target.optionKey) || rawItems[index] || null;
    const feedTitle = cleanText(matched?.feedTitle || '', 90);
    const feedDescription = cleanText(matched?.feedDescription || '', 240);
    if (!feedTitle || !feedDescription) {
      throw new Error(`AI returned incomplete feed copy for "${target.label}".`);
    }
    return {
      optionKey: target.optionKey,
      value: target.value,
      label: target.label,
      feedTitle,
      feedDescription,
      requiredTools: cleanKitList(matched?.requiredTools),
      requiredConsumables: cleanKitList(matched?.requiredConsumables),
    };
  });

  return results;
}

async function generateAdminFeedCopy({
  targetType = 'question_option_single',
  serviceContext = {},
  serviceOptionContext = null,
  dependencyChain = [],
  precedingQuestions = [],
  targetQuestion = null,
  targetOptions = [],
  geminiProjectId = '',
  geminiLocation = 'global',
  geminiModel = DEFAULT_MODEL,
  geminiApiKey = '',
  geminiApiModel = '',
  timeoutMs = 45_000,
  clientFactory = createVertexGeminiClient,
  apiKeyClientFactory = createApiKeyGeminiClient,
  client = null,
  apiKeyClient = null,
} = {}) {
  const modelId = String(geminiModel || DEFAULT_MODEL).trim();
  const apiModelId = String(geminiApiModel || modelId || DEFAULT_MODEL).trim();
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(modelId) || !/^[a-zA-Z0-9._-]{1,100}$/.test(apiModelId)) {
    throw new Error('Gemini model configuration is invalid.');
  }

  const sanitizedInput = sanitizeFeedCopyPayload({
    targetType,
    serviceContext,
    serviceOptionContext,
    dependencyChain,
    precedingQuestions,
    targetQuestion,
    targetOptions,
  });

  const prompt = buildAdminFeedCopyPrompt(sanitizedInput);
  const generationConfig = {
    temperature: 0.35,
    maxOutputTokens: 2048,
    responseMimeType: 'application/json',
    responseSchema: FEED_COPY_RESPONSE_SCHEMA,
  };
  const contents = [{ role: 'user', parts: [{ text: prompt }] }];

  const hasVertex = Boolean(client || String(geminiProjectId || '').trim());
  const resolvedApiKey = String(geminiApiKey || '').trim();
  const hasApiFallback = Boolean(apiKeyClient || resolvedApiKey);

  let response = null;
  let usedModel = modelId;
  let lastError = null;

  if (hasVertex || !hasApiFallback) {
    try {
      const geminiClient = client || clientFactory({
        projectId: geminiProjectId,
        location: geminiLocation,
        timeoutMs,
      });
      response = await generateVertexGeminiContent({
        client: geminiClient,
        model: modelId,
        contents,
        config: generationConfig,
      });
    } catch (error) {
      lastError = error;
    }
  }

  if (!response && hasApiFallback) {
    const fallbackClient = apiKeyClient || apiKeyClientFactory({
      apiKey: resolvedApiKey,
      timeoutMs,
    });
    usedModel = apiModelId;
    response = await generateApiKeyGeminiContent({
      client: fallbackClient,
      model: apiModelId,
      contents,
      config: generationConfig,
    });
  } else if (!response) {
    throw lastError || new Error('Gemini feed copy generation failed.');
  }

  const rawJson = parseJsonResponse(geminiResponseText(response));
  const items = sanitizeFeedCopyOutput(rawJson, sanitizedInput.targetOptions);

  return {
    targetType: sanitizedInput.targetType,
    items,
    model: usedModel,
  };
}

module.exports = {
  ALLOWED_TARGET_TYPES,
  DEFAULT_MODEL,
  FEED_COPY_RESPONSE_SCHEMA,
  buildAdminFeedCopyPrompt,
  cleanKitList,
  generateAdminFeedCopy,
  sanitizeFeedCopyOutput,
  sanitizeFeedCopyPayload,
};
