import config from '../config/index.js';
import logger from '../config/logger.js';
import { listModelIds } from './openrouter.js';

/**
 * Startup check: every configured model ID must exist on OpenRouter.
 * Catches retired or mistyped models before a learner hits them (doc 09, section 8).
 * No AI cost: it only lists models.
 */
export async function checkConfiguredModels() {
  if (!config.ai.openrouter.apiKey) {
    logger.warn('AI health check skipped: SC_OPENROUTER_API_KEY is not set');
    return { ok: false, skipped: true, missing: [] };
  }
  const configured = Object.entries(config.ai.models).flatMap(([tier, m]) =>
    [m.primary, m.fallback].filter(Boolean).map((id) => ({ tier, id })),
  );
  const available = await listModelIds();
  const missing = configured.filter((m) => !available.has(m.id));
  if (missing.length) {
    const list = missing.map((m) => `${m.tier}: ${m.id}`).join(', ');
    if (config.ai.healthCheckStrict) throw new Error(`Configured AI models not found on OpenRouter: ${list}`);
    logger.error(`Configured AI models not found on OpenRouter: ${list}`);
  } else {
    logger.info(`✅ AI models available: ${configured.map((m) => m.id).join(', ')}`);
  }
  return { ok: missing.length === 0, skipped: false, missing };
}
