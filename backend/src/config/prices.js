/**
 * List prices in USD per 1M tokens (Road-Map doc 09 section 4, Nov 2026).
 * Used only when the provider does not report the cost itself. OpenRouter
 * returns usage.cost when asked, and that figure is preferred.
 * Update this table when prices change; the cost page recalculates from logged tokens.
 */
export const PRICES_PER_MTOK = Object.freeze({
  'anthropic/claude-haiku-5.5': { input: 0.1, output: 0.5 },
  'anthropic/claude-sonnet-5.5': { input: 2, output: 10 },
  'anthropic/claude-opus-5.5': { input: 4, output: 20 },
  'openai/gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gemini-embedding-001': { input: 0.15, output: 0 },
});

/** Estimated cost in USD. Unknown models return null so they show up on the cost page. */
export function estimateCostUsd(model, inputTokens = 0, outputTokens = 0) {
  const price = PRICES_PER_MTOK[model];
  if (!price) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
