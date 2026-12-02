/**
 * Every AI call names a route. The route decides tier, output size and caching
 * (Road-Map doc 09 sections 4 and 8). Moving a route to another tier is a
 * change here, not in calling code.
 *
 * cache:
 *   'input'      exact input-hash cache (one-time content routes)
 *   'first_turn' answer cache only for the first question in a conversation
 *   'none'       never cached (roleplay, scoring)
 * timeoutMs: optional per-call timeout; default is the provider client's 120 s.
 */
export const AI_ROUTES = Object.freeze({
  // Tier 3: one-time authoring
  // 6000: the larger industry pages (8 pain points, 7 FAQs) need more than 4000
  segment_profile: { tier: 'tier3', maxTokens: 6000, cache: 'input' },
  // One call per source group (competitor, trust, pricing, segment dimension…),
  // kept small so a single call stays well inside the provider timeout
  objection_library: { tier: 'tier3', maxTokens: 10000, cache: 'input' },
  // The whole outline is one call (~14 modules, ~11k output tokens, ~3 minutes on Opus);
  // headroom on both, since only tokens used are billed
  course_outline: { tier: 'tier3', maxTokens: 24000, cache: 'input', timeoutMs: 420_000 },
  // One call per lesson, so "regenerate one section" is one call
  lesson_write: { tier: 'tier3', maxTokens: 6000, cache: 'input', timeoutMs: 240_000 },
  // One call per lesson (8–10 questions), so each call stays small
  question_pool: { tier: 'tier3', maxTokens: 8000, cache: 'input', timeoutMs: 240_000 },
  persona_card: { tier: 'tier3', maxTokens: 3000, cache: 'input' },
  sync_new_chapter: { tier: 'tier3', maxTokens: 8000, cache: 'input' },

  // Tier 1: high volume
  // One call per lesson, checking all its questions at once
  question_verify: { tier: 'tier1', maxTokens: 2500, cache: 'input' },
  assistant_answer: { tier: 'tier1', maxTokens: 800, cache: 'first_turn' },
  roleplay_practice: { tier: 'tier1', maxTokens: 400, cache: 'none' },
  score_practice: { tier: 'tier1', maxTokens: 2000, cache: 'none' },
  practice_persona: { tier: 'tier1', maxTokens: 2000, cache: 'input' },
  sync_classify: { tier: 'tier1', maxTokens: 400, cache: 'input' },

  // Tier 2: certification
  roleplay_certification: { tier: 'tier2', maxTokens: 400, cache: 'none' },
  score_certification: { tier: 'tier2', maxTokens: 2500, cache: 'none' },

  // Day-1 connectivity check (scripts/check-ai.mjs)
  health_ping_tier1: { tier: 'tier1', maxTokens: 50, cache: 'none' },
  health_ping_tier2: { tier: 'tier2', maxTokens: 50, cache: 'none' },
  health_ping_tier3: { tier: 'tier3', maxTokens: 50, cache: 'none' },
});
