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
 * promptCache: mark the system prompt for provider prompt caching (Anthropic
 *   models only). Used where the same long prefix repeats every turn (roleplay).
 *   Check cached tokens in ai_usage_log before counting on the saving.
 * reasoningEffort: 'low' | 'medium' | 'high'. Current models reason by default
 *   and reasoning tokens count against maxTokens: measured 2 Dec on Haiku 5.5,
 *   a roleplay reply spent 300–400 tokens reasoning and came back empty at a
 *   400 cap. 'low' (~110 reasoning tokens) followed the roleplay rules best.
 *   Reasoning text is never shown to users.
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
  // Admin-built personas (certification and listed practice buyers)
  // A card is ~2,500 tokens; headroom for reasoning (only tokens used are billed)
  persona_card: { tier: 'tier3', maxTokens: 8000, cache: 'input', timeoutMs: 180_000 },
  // Daily sync: a draft lesson for a new feature page (queued for SuperAdmin review)
  sync_new_chapter: { tier: 'tier3', maxTokens: 8000, cache: 'input', timeoutMs: 240_000 },

  // Tier 1: high volume
  // One call per lesson, checking all its questions at once (up to 14). Default
  // reasoning kept for accuracy; 2500 left too little room for it (raised 2 Dec,
  // before the first run). Only tokens used are billed (~$0.004 at the cap)
  question_verify: { tier: 'tier1', maxTokens: 8000, cache: 'input' },
  // Streamed. 800 with default reasoning came close to a cut-off (541 used on
  // 2 Dec); 'low' also shortens the wait for the first word
  assistant_answer: { tier: 'tier1', maxTokens: 1500, cache: 'first_turn', reasoningEffort: 'low' },
  // 1000 covers low-effort reasoning plus a 1–3 sentence reply and the state line
  roleplay_practice: { tier: 'tier1', maxTokens: 1000, cache: 'none', promptCache: true, reasoningEffort: 'low' },
  // A scorecard is ~1,500 tokens of JSON; headroom for low-effort reasoning.
  // promptCache: rubric, buyer and facts are the cached prefix; the transcript follows
  score_practice: { tier: 'tier1', maxTokens: 6000, cache: 'none', promptCache: true, reasoningEffort: 'low', timeoutMs: 150_000 },
  // A learner's own practice buyer, built on demand and reused for the same combination
  // 4000 was cut off on 2 Dec: default reasoning plus the card did not fit
  practice_persona: { tier: 'tier1', maxTokens: 8000, cache: 'input', timeoutMs: 150_000, reasoningEffort: 'low' },
  // Evals only (scripts/roleplay-sim.mjs): an AI salesperson at a set skill level
  roleplay_learner_sim: { tier: 'tier1', maxTokens: 1200, cache: 'none', reasoningEffort: 'low' },
  // Evals only (scripts/eval-injection.mjs): did a buyer reply resist an injection attempt?
  eval_injection_judge: { tier: 'tier1', maxTokens: 1500, cache: 'none', reasoningEffort: 'low' },
  // One call per changed page; 400 left no room for default reasoning (see reasoningEffort)
  sync_classify: { tier: 'tier1', maxTokens: 1500, cache: 'input', reasoningEffort: 'low' },

  // Tier 2: certification
  roleplay_certification: { tier: 'tier2', maxTokens: 1000, cache: 'none', promptCache: true, reasoningEffort: 'low' },
  // Run 3 times per certification call (median); runs 2 and 3 read the prompt cache
  score_certification: { tier: 'tier2', maxTokens: 6000, cache: 'none', promptCache: true, reasoningEffort: 'low', timeoutMs: 180_000 },

  // Day-1 connectivity check (scripts/check-ai.mjs)
  health_ping_tier1: { tier: 'tier1', maxTokens: 50, cache: 'none' },
  health_ping_tier2: { tier: 'tier2', maxTokens: 50, cache: 'none' },
  health_ping_tier3: { tier: 'tier3', maxTokens: 50, cache: 'none' },
});
