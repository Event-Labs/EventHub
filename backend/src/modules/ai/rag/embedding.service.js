const logger = require('../../../core/logger');
const { OLLAMA_BASE_URL } = require('../../../infrastructure/ai/ollama.client');

const PREFERRED_EMBED_MODELS = [
  process.env.OLLAMA_EMBEDDING_MODEL,
  'bge-m3',
  'nomic-embed-text',
  'all-minilm',
].filter(Boolean);

const EMBED_TIMEOUT_MS = Number(process.env.OLLAMA_EMBED_TIMEOUT_MS || 15000);

let resolvedModelCache = undefined;
let lastCheckedAt = 0;

/**
 * Resolve the best available dedicated embedding model installed in Ollama.
 * Returns the model name or null if none is installed.
 */
async function resolveAvailableEmbeddingModel() {
  const now = Date.now();
  if (resolvedModelCache !== undefined && now - lastCheckedAt < 60000) {
    return resolvedModelCache;
  }
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      resolvedModelCache = null;
      lastCheckedAt = now;
      return null;
    }
    const data = await res.json();
    const names = (data.models || []).map((m) => String(m.name || '').toLowerCase());
    for (const candidate of PREFERRED_EMBED_MODELS) {
      const target = candidate.toLowerCase();
      const match = names.find((n) => n === target || n.startsWith(`${target}:`));
      if (match) {
        resolvedModelCache = match;
        lastCheckedAt = now;
        return match;
      }
    }
    resolvedModelCache = null;
    lastCheckedAt = now;
    return null;
  } catch {
    resolvedModelCache = null;
    lastCheckedAt = now;
    return null;
  }
}

async function isEmbeddingModelAvailable() {
  const model = await resolveAvailableEmbeddingModel();
  return Boolean(model);
}

/**
 * Generate a dense embedding vector via Ollama /api/embed.
 * Returns null if no dedicated embedding model is available (never fakes vectors).
 */
async function embedText(text, explicitModel = null) {
  const clean = String(text || '').trim();
  if (!clean) return null;

  const model = explicitModel || (await resolveAvailableEmbeddingModel());
  if (!model) {
    return null;
  }

  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: clean }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.embeddings) && Array.isArray(data.embeddings[0])) {
        return data.embeddings[0];
      }
      if (Array.isArray(data.embedding)) {
        return data.embedding;
      }
    }
  } catch (err) {
    logger.warn(`[EmbeddingService] Failed to embed text with ${model}: ${err.message}`);
  }
  return null;
}

function resetAvailabilityCache() {
  resolvedModelCache = undefined;
  lastCheckedAt = 0;
}

module.exports = {
  embedText,
  isEmbeddingModelAvailable,
  resolveAvailableEmbeddingModel,
  resetAvailabilityCache,
  DEFAULT_EMBED_MODEL: PREFERRED_EMBED_MODELS[0] || 'bge-m3',
};
