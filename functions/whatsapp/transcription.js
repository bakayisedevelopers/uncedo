'use strict';

const {
  createApiKeyGeminiClient,
  createVertexGeminiClient,
  generateApiKeyGeminiContent,
  generateVertexGeminiContent,
  geminiResponseText,
} = require('./vertexGemini');

function sanitizeTranscriptText(rawText) {
  return String(rawText || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, 8000);
}

function normalizeAudioMimeType(mimeType = '') {
  const base = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (/^audio\/[a-z0-9.+-]+$/.test(base)) return base;
  return 'audio/ogg';
}

async function transcribeWithOpenAI({ buffer, mimeType, apiKey, model, fetchImpl }) {
  const form = new FormData();
  const extension = String(mimeType || '').includes('ogg') ? 'ogg'
    : String(mimeType || '').includes('mpeg') ? 'mp3'
      : String(mimeType || '').includes('amr') ? 'amr' : 'm4a';
  form.append('file', new Blob([buffer], { type: String(mimeType || 'application/octet-stream') }), `voice-note.${extension}`);
  form.append('model', model);
  form.append('response_format', 'json');
  const response = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const error = new Error('Voice transcription provider rejected the request.');
    error.code = `transcription_http_${response.status}`;
    throw error;
  }
  const payload = await response.json();
  const text = sanitizeTranscriptText(payload?.text);
  if (!text) throw new Error('Voice transcription returned no usable text.');
  return text;
}

function buildGeminiTranscriptionContents({ buffer, mimeType }) {
  return [{
    role: 'user',
    parts: [
      { text: 'Transcribe the spoken words in this voice note accurately as plain text only. Do not add commentary or formatting.' },
      { inlineData: { mimeType: normalizeAudioMimeType(mimeType), data: buffer.toString('base64') } },
    ],
  }];
}

async function transcribeWhatsAppAudio({
  buffer,
  mimeType,
  apiKey,
  model,
  geminiProjectId = '',
  geminiLocation = 'global',
  geminiModel = 'gemini-3.5-flash-lite',
  geminiApiKey = '',
  geminiApiModel = '',
  fetchImpl = fetch,
  geminiClientFactory = createVertexGeminiClient,
  geminiApiClientFactory = createApiKeyGeminiClient,
  geminiClient = null,
  geminiApiClient = null,
} = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 16 * 1024 * 1024) {
    throw new Error('Voice note is empty or too large.');
  }
  const key = String(apiKey || '').trim();
  const modelId = String(model || '').trim();
  const hasOpenAi = Boolean(key && /^[-A-Za-z0-9._]{2,100}$/.test(modelId));
  const vertexProjectId = String(geminiProjectId || '').trim();
  const vertexModelId = String(geminiModel || 'gemini-3.5-flash-lite').trim();
  const hasVertex = Boolean((vertexProjectId || geminiClient) && /^[A-Za-z0-9._-]{1,100}$/.test(vertexModelId));
  const apiFallbackKey = String(geminiApiKey || '').trim();
  const apiFallbackModel = String(geminiApiModel || geminiModel || 'gemini-3.5-flash-lite').trim();
  const hasApiFallback = Boolean((apiFallbackKey || geminiApiClient) && /^[A-Za-z0-9._-]{1,100}$/.test(apiFallbackModel));

  if (!hasOpenAi && !hasVertex && !hasApiFallback) {
    throw new Error('Voice transcription is not configured.');
  }

  let lastError = null;
  if (hasOpenAi) {
    try {
      return await transcribeWithOpenAI({ buffer, mimeType, apiKey: key, model: modelId, fetchImpl });
    } catch (error) {
      lastError = error;
    }
  }

  const contents = buildGeminiTranscriptionContents({ buffer, mimeType });
  if (hasVertex) {
    try {
      const client = geminiClient || geminiClientFactory({ projectId: vertexProjectId, location: geminiLocation, timeoutMs: 30_000 });
      const response = await generateVertexGeminiContent({
        client,
        model: vertexModelId,
        contents,
        config: { temperature: 0, maxOutputTokens: 1000 },
      });
      const text = sanitizeTranscriptText(geminiResponseText(response));
      if (!text) throw new Error('Voice transcription returned no usable text.');
      return text;
    } catch (error) {
      lastError = error;
    }
  }

  if (hasApiFallback) {
    try {
      const client = geminiApiClient || geminiApiClientFactory({ apiKey: apiFallbackKey, timeoutMs: 30_000 });
      const response = await generateApiKeyGeminiContent({
        client,
        model: apiFallbackModel,
        contents,
        config: { temperature: 0, maxOutputTokens: 1000 },
      });
      const text = sanitizeTranscriptText(geminiResponseText(response));
      if (!text) throw new Error('Voice transcription returned no usable text.');
      return text;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('Voice transcription failed.');
}

module.exports = { transcribeWhatsAppAudio };
