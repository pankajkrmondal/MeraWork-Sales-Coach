import prisma from '../config/database.js';
import logger from '../config/logger.js';

export async function getCached(cacheKey) {
  const row = await prisma.ai_cache.findUnique({ where: { cache_key: cacheKey } });
  if (!row) return null;
  prisma.ai_cache
    .update({ where: { cache_key: cacheKey }, data: { hits: { increment: 1 }, last_hit_at: new Date() } })
    .catch((err) => logger.warn('ai_cache hit update failed', { error: err.message }));
  return row;
}

/** Only successful, schema-valid responses are ever stored here. */
export async function setCached({ cacheKey, route, response, model, promptVersion }) {
  try {
    await prisma.ai_cache.upsert({
      where: { cache_key: cacheKey },
      create: { cache_key: cacheKey, route, response, model, prompt_version: promptVersion },
      update: { response, model, prompt_version: promptVersion },
    });
  } catch (err) {
    logger.warn('ai_cache write failed', { route, error: err.message });
  }
}
