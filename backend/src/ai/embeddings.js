/**
 * Gemini embeddings at a fixed dimension (default 768), L2-normalised.
 * Uses the REST API directly so `outputDimensionality` is always honoured,
 * whatever the version of Google's JS library (Road-Map doc 09, step 0.5).
 */
import config from '../config/index.js';
import { ProviderError } from './errors.js';
import { assertWithinBudget } from './budget.js';
import { logUsage } from './usageLog.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const BATCH_SIZE = 50;

export function l2Normalize(vector) {
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (!norm) return vector;
  return vector.map((v) => v / norm);
}

/** pgvector literal, e.g. "[0.1,0.2,...]", for use as $1::vector in raw SQL. */
export function toPgVector(vector) {
  return `[${vector.join(',')}]`;
}

/**
 * @param {string[]} texts
 * @param {'RETRIEVAL_DOCUMENT'|'RETRIEVAL_QUERY'} [taskType]
 * @returns {Promise<number[][]>} one normalised vector per text
 */
export async function embedTexts(texts, taskType = 'RETRIEVAL_DOCUMENT') {
  const { apiKey, embeddingModel, embeddingDims } = config.ai.gemini;
  if (!apiKey) throw new ProviderError('SC_GEMINI_API_KEY is not set', { status: 401 });
  if (!texts.length) return [];

  await assertWithinBudget('embedding');

  const vectors = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const started = Date.now();
    let res;
    try {
      res = await fetch(`${API}/models/${embeddingModel}:batchEmbedContents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          requests: batch.map((text) => ({
            model: `models/${embeddingModel}`,
            content: { parts: [{ text }] },
            taskType,
            outputDimensionality: embeddingDims,
          })),
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new ProviderError(`Gemini embedding request failed: ${err.message}`, { status: 0 });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new ProviderError(`Gemini embedding returned ${res.status}`, { status: res.status, body: body.slice(0, 500) });
    }
    const data = await res.json();
    for (const item of data.embeddings || []) {
      const values = item.values || [];
      if (values.length !== embeddingDims) {
        throw new ProviderError(`Embedding has ${values.length} dimensions, expected ${embeddingDims}`, { status: 500 });
      }
      vectors.push(l2Normalize(values));
    }
    // Gemini does not return token counts here; estimate about 4 characters per token
    const estTokens = Math.ceil(batch.reduce((n, t) => n + t.length, 0) / 4);
    await logUsage({
      route: 'embedding', tier: 'embed', model: embeddingModel,
      usage: { inputTokens: estTokens }, latencyMs: Date.now() - started, status: 'ok',
    });
  }
  return vectors;
}
