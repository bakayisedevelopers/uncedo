'use strict';

const { createHash } = require('node:crypto');
const { GoogleGenAI } = require('@google/genai');
const { classifyFailure } = require('./aiProviderDiagnostics');

const clientCache = new Map();
const apiKeyClientCache = new Map();

function normalizeVertexConfig({ projectId, location = 'global', timeoutMs = 15_000 } = {}) {
  const project = String(projectId || '').trim();
  const region = String(location || 'global').trim();
  const timeout = Number(timeoutMs);
  if (!/^[a-z0-9][a-z0-9-]{4,62}$/.test(project)) {
    const error = new Error('Google Cloud project configuration is missing or invalid.');
    error.code = 'gemini_vertex_project_missing';
    throw error;
  }
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(region)) {
    const error = new Error('Gemini Agent Platform location configuration is invalid.');
    error.code = 'gemini_vertex_location_invalid';
    throw error;
  }
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 60_000) {
    const error = new Error('Gemini Agent Platform timeout configuration is invalid.');
    error.code = 'gemini_vertex_timeout_invalid';
    throw error;
  }
  return { projectId: project, location: region, timeoutMs: timeout };
}

function normalizeApiKeyConfig({ apiKey, timeoutMs = 15_000 } = {}) {
  const key = String(apiKey || '').trim();
  const timeout = Number(timeoutMs);
  if (!key) {
    const error = new Error('Gemini AI Studio API key configuration is missing.');
    error.code = 'gemini_api_key_missing';
    throw error;
  }
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120_000) {
    const error = new Error('Gemini AI Studio timeout configuration is invalid.');
    error.code = 'gemini_api_key_timeout_invalid';
    throw error;
  }
  return { apiKey: key, timeoutMs: timeout };
}

function createVertexGeminiClient({ projectId, location = 'global', timeoutMs = 15_000, GoogleGenAIClass = GoogleGenAI } = {}) {
  const config = normalizeVertexConfig({ projectId, location, timeoutMs });
  const cacheKey = `${config.projectId}:${config.location}:${config.timeoutMs}`;
  const options = {
    vertexai: true,
    project: config.projectId,
    location: config.location,
    // Avoid SDK retries after an uncertain response; callers already have a
    // deterministic fallback and another generation could incur extra cost.
    httpOptions: { timeout: config.timeoutMs, retryOptions: { attempts: 1 } },
  };
  if (GoogleGenAIClass !== GoogleGenAI) return new GoogleGenAIClass(options);
  if (!clientCache.has(cacheKey)) {
    clientCache.set(cacheKey, new GoogleGenAIClass(options));
  }
  return clientCache.get(cacheKey);
}

function createApiKeyGeminiClient({ apiKey, timeoutMs = 15_000, GoogleGenAIClass = GoogleGenAI } = {}) {
  const config = normalizeApiKeyConfig({ apiKey, timeoutMs });
  const cacheKey = createHash('sha256').update(`${config.apiKey}:${config.timeoutMs}`).digest('hex');
  const options = {
    apiKey: config.apiKey,
    httpOptions: {
      timeout: config.timeoutMs,
      retryOptions: { attempts: 1 },
      headers: { 'User-Agent': 'aistudio-build' },
    },
  };
  if (GoogleGenAIClass !== GoogleGenAI) return new GoogleGenAIClass(options);
  if (!apiKeyClientCache.has(cacheKey)) {
    apiKeyClientCache.set(cacheKey, new GoogleGenAIClass(options));
  }
  return apiKeyClientCache.get(cacheKey);
}

function geminiResponseText(response) {
  const direct = typeof response?.text === 'string' ? response.text : '';
  if (direct.trim()) return direct;
  return (Array.isArray(response?.candidates?.[0]?.content?.parts)
    ? response.candidates[0].content.parts
    : [])
    .map((part) => String(part?.text || ''))
    .join('');
}

function extractGeminiQuotaReason(message = '') {
  const lower = String(message || '').toLowerCase();
  if (/free_tier|limit:\s*0\b/.test(lower)) {
    return 'free_tier_limit_zero';
  }
  if (/exceeded your current quota|check your plan and billing|insufficient.?quota/.test(lower)) {
    return 'quota_exhausted';
  }
  return '';
}

function createVertexGeminiError(error, model) {
  const status = Number(error?.status || error?.response?.status || error?.statusCode || 0);
  const message = String(error?.message || '').toLowerCase();
  const quotaReason = extractGeminiQuotaReason(message);
  let code = 'gemini_vertex_request_failed';
  if (/api.{0,50}(disabled|not been used)|serviceusage.*disabled/.test(message)) {
    code = 'gemini_vertex_service_disabled';
  } else if (/billing.{0,50}(disabled|not enabled|closed)|billing account.{0,50}(disabled|closed)/.test(message)) {
    code = 'gemini_vertex_billing_disabled';
  } else if (status > 0) {
    code = `gemini_vertex_http_${status}`;
  } else if (/timeout|timed out|abort/.test(message) || error?.name === 'AbortError') {
    code = 'gemini_vertex_timeout';
  } else if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED'].includes(String(error?.code || ''))) {
    code = 'gemini_vertex_network_error';
  }

  const normalized = new Error('Gemini Agent Platform request failed.');
  normalized.code = code;
  if (quotaReason) normalized.quotaReason = quotaReason;
  const diagnostic = classifyFailure({
    provider: 'gemini',
    status,
    payload: { error: { status: code.toUpperCase().replace(/[^A-Z0-9_]/g, '_') } },
    model,
  });
  if (code === 'gemini_vertex_service_disabled') diagnostic.failureClass = 'service_not_enabled';
  else if (code === 'gemini_vertex_billing_disabled' || quotaReason === 'free_tier_limit_zero') diagnostic.failureClass = 'billing_disabled';
  else if (code === 'gemini_vertex_timeout') diagnostic.failureClass = 'timeout';
  else if (code === 'gemini_vertex_network_error') diagnostic.failureClass = 'network_error';
  else if (status === 400 && /schema|response.?mime|structured output/.test(message)) diagnostic.failureClass = 'invalid_request_schema';
  normalized.providerFailure = diagnostic;
  return normalized;
}

function createApiKeyGeminiError(error, model) {
  const status = Number(error?.status || error?.response?.status || error?.statusCode || 0);
  const message = String(error?.message || '').toLowerCase();
  const quotaReason = extractGeminiQuotaReason(message);
  let code = 'gemini_api_key_request_failed';
  if (/api.{0,50}(disabled|not been used)|serviceusage.*disabled/.test(message)) {
    code = 'gemini_api_key_service_disabled';
  } else if (/billing.{0,50}(disabled|not enabled|closed)|billing account.{0,50}(disabled|closed)/.test(message)) {
    code = 'gemini_api_key_billing_disabled';
  } else if (status > 0) {
    code = `gemini_api_key_http_${status}`;
  } else if (/timeout|timed out|abort/.test(message) || error?.name === 'AbortError') {
    code = 'gemini_api_key_timeout';
  } else if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED'].includes(String(error?.code || ''))) {
    code = 'gemini_api_key_network_error';
  }

  const normalized = new Error('Gemini AI Studio request failed.');
  normalized.code = code;
  if (quotaReason) normalized.quotaReason = quotaReason;
  const diagnostic = classifyFailure({
    provider: 'gemini',
    status,
    payload: { error: { status: code.toUpperCase().replace(/[^A-Z0-9_]/g, '_') } },
    model,
  });
  if (code === 'gemini_api_key_service_disabled') diagnostic.failureClass = 'service_not_enabled';
  else if (code === 'gemini_api_key_billing_disabled' || quotaReason === 'free_tier_limit_zero') diagnostic.failureClass = 'billing_disabled';
  else if (code === 'gemini_api_key_timeout') diagnostic.failureClass = 'timeout';
  else if (code === 'gemini_api_key_network_error') diagnostic.failureClass = 'network_error';
  else if (/api key.{0,30}(invalid|not valid)|invalid api key/.test(message)) diagnostic.failureClass = 'authentication';
  else if (status === 400 && /schema|response.?mime|structured output/.test(message)) diagnostic.failureClass = 'invalid_request_schema';
  normalized.providerFailure = diagnostic;
  return normalized;
}

function isTransientApiKeyGeminiError(error) {
  const status = Number(error?.status || error?.response?.status || error?.statusCode || 0);
  const message = String(error?.message || '').toLowerCase();
  if (/api key.{0,30}(invalid|not valid)|invalid api key|permission_denied|billing|quota|plan and billing|free_tier|limit:\s*0\b/.test(message)) {
    return false;
  }
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (/timeout|timed out|abort|deadline|high demand|temporarily unavailable|unavailable/.test(message) || error?.name === 'AbortError') {
    return true;
  }
  return ['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(String(error?.code || ''));
}

async function generateVertexGeminiContent({ client, model, contents, config } = {}) {
  try {
    return await client.models.generateContent({ model, contents, config });
  } catch (error) {
    throw createVertexGeminiError(error, model);
  }
}

async function generateApiKeyGeminiContent({
  client,
  model,
  contents,
  config,
  maxAttempts = 3,
  retryDelayMs = 350,
} = {}) {
  const attempts = Number.isInteger(maxAttempts) && maxAttempts > 0 ? Math.min(5, maxAttempts) : 3;
  const baseDelay = Number.isFinite(Number(retryDelayMs)) && Number(retryDelayMs) >= 0 ? Number(retryDelayMs) : 350;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await client.models.generateContent({ model, contents, config });
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isTransientApiKeyGeminiError(error)) {
        throw createApiKeyGeminiError(error, model);
      }
      if (baseDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, baseDelay * attempt));
      }
    }
  }
  throw createApiKeyGeminiError(lastError, model);
}

module.exports = {
  createApiKeyGeminiClient,
  createApiKeyGeminiError,
  createVertexGeminiClient,
  createVertexGeminiError,
  generateApiKeyGeminiContent,
  generateVertexGeminiContent,
  geminiResponseText,
  normalizeApiKeyConfig,
  normalizeVertexConfig,
};
