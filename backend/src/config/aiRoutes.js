/**
 * Every AI call names a route. The route decides tier, output size and caching
 * (Road-Map doc 09 sections 4 and 8). Moving a route to another tier is a
 * change here, not in calling code.
 *
 * cache:
 *   'input'      exact input-hash cache (one-time content routes)
 *   'first_turn' answer cache only for the first question in a conversation
 *   'none'       never cached (roleplay, scoring)
 */
export const AI_ROUTES = Object.freeze({
  // Tier 3: one-time authoring
  // 6000: the larger industry pages (8 pain points, 7 FAQs) need more than 4000
  segment_profile: { tier: 'tier3', maxTokens: 6000, cache: 'input' },
  // One call per source group (competitor, trust, pricing, segment dimension…),
  // kept small so a single call stays well inside the provider timeout
  objection_library: { tier: 'tier3', maxTokens: 10000, cache: 'input' },
  course_outline: { tier: 'tier3', maxTokens: 8000, cache: 'input' },
  lesson_write: { tier: 'tier3', maxTokens: 8000, cache: 'input' },
  question_pool: { tier: 'tier3', maxTokens: 12000, cache: 'input' },
  persona_card: { tier: 'tier3', maxTokens: 3000, cache: 'input' },
  sync_new_chapter: { tier: 'tier3', maxTokens: 8000, cache: 'input' },

  // Tier 1: high volume
  question_verify: { tier: 'tier1', maxTokens: 800, cache: 'input' },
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
