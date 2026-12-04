/**
 * AI gateway: the ONLY place in the codebase that calls a chat model
 * (Road-Map doc 09, section 8). In order, callAI():
 *   1. looks up the route (tier, max tokens, cache mode)
 *   2. checks the cache (input hash; first-turn answers only for the assistant)
 *   3. checks the spending caps
 *   4. calls the model, with structured output when a zod schema is given
 *   5. validates the output with zod; on failure retries once on the same model
 *      (not when the output was cut off at max_tokens: that would repeat)
 *   6. on provider errors retries with backoff, then falls back to the SAME-tier
 *      alternative only (never a dearer tier)
 *   7. logs tokens, cost, latency and status
 *   8. caches only successful, schema-valid output
 *
 * Per-user daily limits (practice roleplays, assistant questions) are applied by
 * the calling services before they call the gateway, because they count sessions
 * and questions rather than model calls.
 */
import config from '../config/index.js';
import logger from '../config/logger.js';
import { AI_ROUTES } from '../config/aiRoutes.js';
import { hashValue } from '../utils/hash.js';
import { parseModelJson } from '../utils/json.js';
import { chatCompletion, chatCompletionStream } from './openrouter.js';
import { assertWithinBudget } from './budget.js';
import { getCached, setCached } from './cache.js';
import { logUsage } from './usageLog.js';
import { InvalidOutputError, ProviderError, RefusedError } from './errors.js';
import { toStrictJsonSchema } from './jsonSchema.js';

const PROVIDER_ATTEMPTS = 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function modelsForTier(tier) {
  const t = config.ai.models[tier];
  if (!t) throw new Error(`Unknown AI tier: ${tier}`);
  return [t.primary, t.fallback].filter(Boolean);
}

/**
 * @param {object} p
 * @param {string} p.route                 key in config/aiRoutes.js
 * @param {string} [p.system]              stable instructions first (persona, rules, product facts)
 * @param {{role:'user'|'assistant', content:string}[]} p.messages
 * @param {import('zod').ZodTypeAny} [p.schema]  expected output; omit for free text
 * @param {string} [p.schemaName]
 * @param {string} [p.promptVersion]       e.g. "segment_profile@v1"
 * @param {string} [p.userId]
 * @param {number} [p.conversationTurn]    1 for the first question in a conversation
 * @param {object} [p.cacheKeyParts]       extra cache inputs, e.g. { moduleContentHash }
 * @returns {Promise<{ data: any, text: string, model: string, cached: boolean, costUsd: number }>}
 */
export async function callAI({
  route,
  system = '',
  messages,
  schema,
  schemaName,
  promptVersion = null,
  userId = null,
  conversationTurn,
  cacheKeyParts = {},
}) {
  const def = AI_ROUTES[route];
  if (!def) throw new Error(`Unknown AI route: ${route}`);
  const models = modelsForTier(def.tier);

  // 2. Cache
  const useCache = def.cache === 'input' || (def.cache === 'first_turn' && conversationTurn === 1);
  const cacheKey = useCache
    ? hashValue({ route, promptVersion, model: models[0], system, messages, cacheKeyParts })
    : null;
  if (cacheKey) {
    const hit = await getCached(cacheKey);
    if (hit) {
      await logUsage({ route, tier: def.tier, model: hit.model, userId, promptVersion, status: 'cache_hit' });
      return { data: hit.response.data, text: hit.response.text, model: hit.model, cached: true, costUsd: 0 };
    }
  }

  // 3. Budget
  try {
    await assertWithinBudget(route);
  } catch (err) {
    await logUsage({ route, tier: def.tier, model: models[0], userId, promptVersion, status: 'budget_blocked' });
    throw err;
  }

  const jsonSchema = schema ? toStrictJsonSchema(schema) : undefined;
  let lastError = null;

  // 4–6. Call, validate, retry, same-tier fallback
  for (const model of models) {
    let invalidRetried = false;
    for (let attempt = 1; attempt <= PROVIDER_ATTEMPTS; attempt += 1) {
      const started = Date.now();
      let result;
      try {
        result = await chatCompletion({
          model, system, messages, maxTokens: def.maxTokens, jsonSchema, schemaName,
          cacheSystem: !!def.promptCache, reasoningEffort: def.reasoningEffort || null,
          // Long one-time authoring outputs need more than the default 120 s
          signal: def.timeoutMs ? AbortSignal.timeout(def.timeoutMs) : undefined,
        });
      } catch (err) {
        lastError = err;
        await logUsage({
          route, tier: def.tier, model, userId, promptVersion,
          latencyMs: Date.now() - started, status: 'provider_error', error: err.message,
        });
        if (err instanceof ProviderError && err.retryable) {
          if (attempt < PROVIDER_ATTEMPTS) {
            await sleep(1000 * 2 ** (attempt - 1));
            continue;
          }
          logger.warn(`AI route ${route}: ${model} failed, trying same-tier fallback`, { error: err.message });
          break; // next model in the same tier
        }
        throw err; // 4xx such as a bad request or bad key: do not retry
      }

      const latencyMs = Date.now() - started;

      // Refusals are final: never retried and never sent to another model
      if (result.refusal || result.finishReason === 'refusal' || result.finishReason === 'content_filter') {
        await logUsage({ route, tier: def.tier, model, userId, promptVersion, usage: result.usage, latencyMs, status: 'refused' });
        throw new RefusedError();
      }

      // 5. Validate
      let data = result.text;
      let invalidReason = null;
      if (result.finishReason === 'length') {
        invalidReason = 'output cut off at max_tokens';
      } else if (schema) {
        const parsed = parseModelJson(result.text);
        if (!parsed.ok) invalidReason = parsed.error;
        else {
          const checked = schema.safeParse(parsed.value);
          if (checked.success) data = checked.data;
          else invalidReason = `schema mismatch: ${checked.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`;
        }
      }

      if (invalidReason) {
        lastError = new InvalidOutputError(invalidReason);
        await logUsage({
          route, tier: def.tier, model, userId, promptVersion,
          usage: result.usage, latencyMs, status: 'invalid_output', error: invalidReason,
        });
        // A cut-off output almost always repeats on retry: fail at once instead of paying twice
        if (!invalidRetried && result.finishReason !== 'length') {
          invalidRetried = true;
          attempt -= 1; // one extra try on the same model, independent of provider retries
          continue;
        }
        throw lastError; // fail cleanly; never count or cache it
      }

      // 7. Log success, 8. cache
      const costUsd = await logUsage({
        route, tier: def.tier, model: result.model, userId, promptVersion, usage: result.usage, latencyMs, status: 'ok',
      });
      if (cacheKey) {
        await setCached({ cacheKey, route, response: { data, text: result.text }, model: result.model, promptVersion });
      }
      return { data, text: result.text, model: result.model, cached: false, costUsd };
    }
  }

  throw lastError || new ProviderError(`All models failed for route ${route}`);
}

/**
 * Streaming variant for free-text routes (Learning Assistant, roleplay), with the
 * same rules as callAI: route lookup, cache (first-turn only for the assistant),
 * caps, same-tier fallback, logging, and caching only successful answers.
 * Fallback is possible only before any text reached the learner.
 *
 * @param {object} p  as callAI, without schema, plus:
 * @param {(text: string) => void} p.onDelta  receives each piece of the answer
 * @param {AbortSignal} [p.signal]            aborts when the learner disconnects
 * @returns {Promise<{ text: string, model: string, cached: boolean, costUsd: number, cacheKey: string|null }>}
 */
export async function streamAI({
  route,
  system = '',
  messages,
  promptVersion = null,
  userId = null,
  conversationTurn,
  cacheKeyParts = {},
  onDelta,
  signal,
}) {
  const def = AI_ROUTES[route];
  if (!def) throw new Error(`Unknown AI route: ${route}`);
  const models = modelsForTier(def.tier);

  const useCache = def.cache === 'input' || (def.cache === 'first_turn' && conversationTurn === 1);
  const cacheKey = useCache ? hashValue({ route, promptVersion, model: models[0], system, messages, cacheKeyParts }) : null;
  if (cacheKey) {
    const hit = await getCached(cacheKey);
    if (hit) {
      await logUsage({ route, tier: def.tier, model: hit.model, userId, promptVersion, status: 'cache_hit' });
      onDelta?.(hit.response.text);
      return { text: hit.response.text, model: hit.model, cached: true, costUsd: 0, cacheKey };
    }
  }

  try {
    await assertWithinBudget(route);
  } catch (err) {
    await logUsage({ route, tier: def.tier, model: models[0], userId, promptVersion, status: 'budget_blocked' });
    throw err;
  }

  let lastError = null;
  for (const model of models) {
    const started = Date.now();
    let result;
    try {
      result = await chatCompletionStream({
        model, system, messages, maxTokens: def.maxTokens, onDelta,
        cacheSystem: !!def.promptCache, reasoningEffort: def.reasoningEffort || null,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(def.timeoutMs || 120_000)]) : undefined,
      });
    } catch (err) {
      lastError = err;
      await logUsage({
        route, tier: def.tier, model, userId, promptVersion,
        latencyMs: Date.now() - started, status: 'provider_error', error: err.message,
      });
      if (err instanceof ProviderError && err.retryable && !err.started && !signal?.aborted) {
        logger.warn(`AI route ${route}: ${model} failed before streaming, trying same-tier fallback`, { error: err.message });
        continue;
      }
      throw err;
    }

    const latencyMs = Date.now() - started;
    if (result.finishReason === 'content_filter' || result.finishReason === 'refusal') {
      await logUsage({ route, tier: def.tier, model, userId, promptVersion, usage: result.usage, latencyMs, status: 'refused' });
      throw new RefusedError();
    }
    if (!result.text.trim()) {
      await logUsage({ route, tier: def.tier, model, userId, promptVersion, usage: result.usage, latencyMs, status: 'invalid_output', error: 'empty answer' });
      throw new InvalidOutputError('empty answer');
    }

    const costUsd = await logUsage({
      route, tier: def.tier, model: result.model, userId, promptVersion, usage: result.usage, latencyMs, status: 'ok',
      error: result.finishReason === 'length' ? 'output cut off at max_tokens' : undefined,
    });
    // A cut-off answer is shown, but never cached
    if (cacheKey && result.finishReason !== 'length') {
      await setCached({ cacheKey, route, response: { data: result.text, text: result.text }, model: result.model, promptVersion });
    }
    return { text: result.text, model: result.model, cached: false, costUsd, cacheKey: result.finishReason !== 'length' ? cacheKey : null };
  }
  throw lastError || new ProviderError(`All models failed for route ${route}`);
}
