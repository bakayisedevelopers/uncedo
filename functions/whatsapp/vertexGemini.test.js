'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { safeProviderFailures } = require('./aiProviderDiagnostics');
const {
  createApiKeyGeminiClient,
  createApiKeyGeminiError,
  createVertexGeminiClient,
  createVertexGeminiError,
  generateApiKeyGeminiContent,
  geminiResponseText,
  normalizeApiKeyConfig,
  normalizeVertexConfig,
} = require('./vertexGemini');

test('Vertex Gemini client uses project ADC, global location, bounded timeout, and no retry', () => {
  let options;
  class FakeGoogleGenAI {
    constructor(value) { options = value; }
  }
  const client = createVertexGeminiClient({
    projectId: 'uncedo-test-123',
    GoogleGenAIClass: FakeGoogleGenAI,
  });
  assert.ok(client instanceof FakeGoogleGenAI);
  assert.deepEqual(options, {
    vertexai: true,
    project: 'uncedo-test-123',
    location: 'global',
    httpOptions: { timeout: 15_000, retryOptions: { attempts: 1 } },
  });
  assert.equal(Object.hasOwn(options, 'apiKey'), false);
});

test('API key Gemini client uses API key, bounded timeout, User-Agent header, and no retry', () => {
  let options;
  class FakeGoogleGenAI {
    constructor(value) { options = value; }
  }
  const client = createApiKeyGeminiClient({
    apiKey: 'fake-ai-studio-key',
    timeoutMs: 20_000,
    GoogleGenAIClass: FakeGoogleGenAI,
  });
  assert.ok(client instanceof FakeGoogleGenAI);
  assert.deepEqual(options, {
    apiKey: 'fake-ai-studio-key',
    httpOptions: {
      timeout: 20_000,
      retryOptions: { attempts: 1 },
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
  assert.equal(Object.hasOwn(options, 'vertexai'), false);
  assert.throws(() => normalizeApiKeyConfig({ apiKey: '' }), { code: 'gemini_api_key_missing' });
});

test('Vertex project and location configuration are validated without requiring an API key', () => {
  assert.deepEqual(normalizeVertexConfig({ projectId: 'uncedo-test-123' }), {
    projectId: 'uncedo-test-123', location: 'global', timeoutMs: 15_000,
  });
  assert.throws(() => createVertexGeminiClient({ projectId: '' }), { code: 'gemini_vertex_project_missing' });
  assert.throws(() => normalizeVertexConfig({ projectId: 'uncedo-test-123', location: 'bad/region' }), { code: 'gemini_vertex_location_invalid' });
});

test('Vertex and API-key provider errors expose safe codes and diagnostics without exposing secrets', () => {
  const error = createVertexGeminiError(Object.assign(new Error('private request content; responseSchema was invalid'), { status: 400 }), 'gemini-3.5-flash-lite');
  assert.equal(error.code, 'gemini_vertex_http_400');
  assert.equal(error.message, 'Gemini Agent Platform request failed.');
  assert.deepEqual(safeProviderFailures([error])[0], {
    provider: 'gemini', httpStatus: 400, model: 'gemini-3.5-flash-lite', failureClass: 'invalid_request_schema',
  });
  assert.doesNotMatch(`${error.message} ${JSON.stringify(error.providerFailure)}`, /private request|responseSchema/i);

  const disabled = createVertexGeminiError(new Error('Vertex API has not been used in project 123 before or it is disabled'), 'gemini-3.5-flash-lite');
  assert.equal(disabled.code, 'gemini_vertex_service_disabled');
  assert.equal(safeProviderFailures([disabled])[0].failureClass, 'service_not_enabled');
  assert.doesNotMatch(`${disabled.message} ${JSON.stringify(disabled.providerFailure)}`, /123/);

  const apiKeyErr = createApiKeyGeminiError(Object.assign(new Error('API key not valid: secret-key-123'), { status: 400 }), 'gemini-3.5-flash-lite');
  assert.equal(apiKeyErr.code, 'gemini_api_key_http_400');
  assert.equal(apiKeyErr.message, 'Gemini AI Studio request failed.');
  assert.equal(safeProviderFailures([apiKeyErr])[0].failureClass, 'authentication');
  assert.doesNotMatch(`${apiKeyErr.message} ${JSON.stringify(apiKeyErr.providerFailure)}`, /secret-key-123/);
});

test('Vertex response text helper reads SDK text or candidate text parts', () => {
  assert.equal(geminiResponseText({ text: '{"ok":true}' }), '{"ok":true}');
  assert.equal(geminiResponseText({ candidates: [{ content: { parts: [{ text: 'answer' }, { text: '!' }] } }] }), 'answer!');
  assert.equal(geminiResponseText({}), '');
});

test('generateApiKeyGeminiContent retries transient 503/504 spikes and fails fast on quota or invalid-argument errors', async () => {
  let transientAttempts = 0;
  const recovered = await generateApiKeyGeminiContent({
    client: {
      models: {
        generateContent: async () => {
          transientAttempts += 1;
          if (transientAttempts === 1) throw Object.assign(new Error('high demand'), { status: 503 });
          if (transientAttempts === 2) throw Object.assign(new Error('Deadline expired'), { status: 504 });
          return { text: '{"ok":true}' };
        },
      },
    },
    model: 'gemini-3.5-flash-lite',
    contents: [],
    config: {},
    retryDelayMs: 0,
  });
  assert.equal(transientAttempts, 3);
  assert.equal(recovered.text, '{"ok":true}');

  let quotaAttempts = 0;
  await assert.rejects(
    generateApiKeyGeminiContent({
      client: {
        models: {
          generateContent: async () => {
            quotaAttempts += 1;
            throw Object.assign(new Error('You exceeded your current quota, please check your plan and billing details.'), { status: 429 });
          },
        },
      },
      model: 'gemini-3.1-flash-lite-image',
      contents: [],
      config: {},
      retryDelayMs: 0,
    }),
    { code: 'gemini_api_key_http_429' },
  );
  assert.equal(quotaAttempts, 1);

  let badRequestAttempts = 0;
  await assert.rejects(
    generateApiKeyGeminiContent({
      client: {
        models: {
          generateContent: async () => {
            badRequestAttempts += 1;
            throw Object.assign(new Error('INVALID_ARGUMENT'), { status: 400 });
          },
        },
      },
      model: 'gemini-3.5-flash-lite',
      contents: [],
      config: {},
      retryDelayMs: 0,
    }),
    { code: 'gemini_api_key_http_400' },
  );
  assert.equal(badRequestAttempts, 1);
});

test('createApiKeyGeminiError distinguishes free-tier limit: 0 and quota exhaustion from temporary rate limits', () => {
  const limitZeroErr = createApiKeyGeminiError(
    Object.assign(
      new Error('You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3.1-flash-lite-image'),
      { status: 429 },
    ),
    'gemini-3.1-flash-lite-image',
  );
  assert.equal(limitZeroErr.code, 'gemini_api_key_http_429');
  assert.equal(limitZeroErr.quotaReason, 'free_tier_limit_zero');
  assert.equal(safeProviderFailures([limitZeroErr])[0].failureClass, 'billing_disabled');

  const exhaustedErr = createApiKeyGeminiError(
    Object.assign(
      new Error('You exceeded your current quota, please check your plan and billing details.'),
      { status: 429 },
    ),
    'gemini-3.1-flash-lite-image',
  );
  assert.equal(exhaustedErr.code, 'gemini_api_key_http_429');
  assert.equal(exhaustedErr.quotaReason, 'quota_exhausted');
  assert.equal(safeProviderFailures([exhaustedErr])[0].failureClass, 'quota_or_rate_limit');

  const transient429Err = createApiKeyGeminiError(
    Object.assign(new Error('Too many requests per minute'), { status: 429 }),
    'gemini-3.1-flash-lite-image',
  );
  assert.equal(transient429Err.code, 'gemini_api_key_http_429');
  assert.equal(transient429Err.quotaReason, undefined);
  assert.equal(safeProviderFailures([transient429Err])[0].failureClass, 'quota_or_rate_limit');
});

