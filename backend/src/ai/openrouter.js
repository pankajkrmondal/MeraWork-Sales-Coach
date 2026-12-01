import config from '../config/index.js';
import { ProviderError } from './errors.js';

const { baseUrl, apiKey, timeoutMs } = config.ai.openrouter;

function headers() {
  if (!apiKey) throw new ProviderError('SC_OPENROUTER_API_KEY is not set', { status: 401 });
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'X-Title': 'Sales Coach',
  };
}

async function request(path, init = {}) {
  let res;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headers(), ...(init.headers || {}) },
      signal: init.signal || AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ProviderError(`OpenRouter request failed: ${err.message}`, { status: 0 });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ProviderError(`OpenRouter ${path} returned ${res.status}`, { status: res.status, body: body.slice(0, 500) });
  }
  return res.json();
}

/**
 * One chat completion. Never sends temperature/top_p: current Claude models reject them.
 * @param {object} p
 * @param {string} p.model OpenRouter model ID
 * @param {string} [p.system] system prompt (stable content first, so prompt caching can apply)
 * @param {{role:'user'|'assistant', content:string}[]} p.messages
 * @param {number} p.maxTokens
 * @param {object} [p.jsonSchema] JSON Schema for structured output
 * @param {string} [p.schemaName]
 */
export async function chatCompletion({ model, system, messages, maxTokens, jsonSchema, schemaName, signal }) {
  const body = {
    model,
    messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
    max_tokens: maxTokens,
    // Ask OpenRouter to include the real cost and cached tokens in `usage`
    usage: { include: true },
  };
  if (jsonSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: { name: schemaName || 'output', strict: true, schema: jsonSchema },
    };
  }

  const data = await request('/chat/completions', { method: 'POST', body: JSON.stringify(body), signal });
  const choice = data.choices?.[0];
  const usage = data.usage || {};
  return {
    text: choice?.message?.content ?? '',
    refusal: choice?.message?.refusal || null,
    finishReason: choice?.finish_reason || choice?.native_finish_reason || null,
    model: data.model || model,
    usage: {
      inputTokens: usage.prompt_tokens ?? 0,
      outputTokens: usage.completion_tokens ?? 0,
      cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
      costUsd: typeof usage.cost === 'number' ? usage.cost : null,
    },
  };
}

/** IDs of all models OpenRouter currently serves (no AI cost). */
export async function listModelIds() {
  const data = await request('/models', { method: 'GET' });
  return new Set((data.data || []).map((m) => m.id));
}

/**
 * Remaining credit in USD: the lower of this key's own limit and the account balance.
 * Both matter: on 23 Nov 2026 the ATS key limit was fine but the account ran dry.
 */
export async function getRemainingCreditUsd() {
  const key = await request('/key', { method: 'GET' });
  const k = key.data || {};
  const keyLeft = k.limit === null || k.limit === undefined ? Infinity : Number(k.limit_remaining);

  let accountLeft = Infinity;
  try {
    const credits = await request('/credits', { method: 'GET' });
    const c = credits.data || {};
    accountLeft = Number(c.total_credits) - Number(c.total_usage);
  } catch {
    // /credits may need a management key; fall back to the key limit alone
  }
  return Math.min(keyLeft, accountLeft);
}
