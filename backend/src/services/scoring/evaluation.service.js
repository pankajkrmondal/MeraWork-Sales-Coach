/**
 * Roleplay scoring (doc 09 step 6.1, doc 08 sections 3–4).
 *
 *  - Practice calls are scored once on Tier 1 (score_practice).
 *  - Certification calls are scored 3 times on Tier 2 (score_certification):
 *    the median per dimension is kept, each dimension's evidence comes from a run
 *    that gave the median score, and the written feedback comes from the run
 *    whose overall score is the median, so text and numbers agree.
 *  - The overall percentage is computed in code from the rubric weights.
 *  - The scorer sees the rubric with anchors, the buyer's card with its hidden
 *    objections and their approved library answers, product facts (pricing rule
 *    plus the published website excerpts closest to what the salesperson said),
 *    and the course modules for recommendations. Learner messages are wrapped in
 *    <learner_utterance> tags.
 *  - Code checks: every rubric key present, scores 0–100, evidence quotes must be
 *    found in the salesperson's own messages (otherwise the quote is dropped),
 *    only known objection references and modules are kept.
 *
 * Scoring runs in the API process in the background; the evaluation row is
 * "pending" meanwhile, and the learner's page polls it. A pending row older than
 * STALE_PENDING_MS (server restarted) can be started again.
 */
import prisma from '../../config/database.js';
import logger from '../../config/logger.js';
import { callAI } from '../../ai/gateway.js';
import { embedTexts } from '../../ai/embeddings.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { evaluationSchema } from '../../ai/schemas/evaluation.js';
import { hybridSearch } from '../ingestion/kbStore.js';
import { loadProductData } from '../products/productData.js';
import { computeOverall, median } from './readiness.js';

// v2 (2 Dec): no objection references ("O10") in learner-facing feedback
const PROMPT = { name: 'roleplay_score', version: 2 };
/** Calls with fewer salesperson messages are not scored (nothing to judge; saves cost). */
export const MIN_LEARNER_TURNS = 3;
export const CERT_RUNS = 3;
const FACT_CHUNKS = 6;
const STALE_PENDING_MS = 10 * 60 * 1000;
const MAX_LIST = 4;
const MAX_MODULES = 3;
const MAX_FACTUAL_ERRORS = 6;

const END_TEXT = {
  learner_ended: 'the salesperson ended the call',
  next_step: 'the buyer agreed to a next step',
  buyer_ended: 'the buyer ended the call without a next step',
  turn_cap: 'the message limit was reached',
  expired: 'the call timed out unfinished',
};

const bullets = (items) => (items || []).map((x) => `- ${x}`).join('\n');

// ── Prompt blocks ──────────────────────────────────────────────────────

export function rubricBlock(dimensions) {
  return dimensions
    .map((d) => {
      const a = d.anchors || {};
      return [
        `## ${d.name} (key: ${d.key})`,
        a.what && `What it measures: ${a.what}`,
        ...['20', '50', '80', '100'].filter((k) => a[k]).map((k) => `- ${k}: ${a[k]}`),
      ].filter(Boolean).join('\n');
    })
    .join('\n\n');
}

/** The buyer card as the scorer needs it: situation, pains, hidden objections with approved answers. */
export function scoringBuyerBlock(card) {
  const c = card.company || {};
  const objections = (card.hidden_objections || [])
    .map((o) => [
      `- [${o.objection_id}] "${o.raise_as}"`,
      `  Satisfied when: ${o.satisfied_when}`,
      o.library?.response && `  Approved answer from the objection library: ${o.library.response}`,
    ].filter(Boolean).join('\n'))
    .join('\n');
  return [
    `${card.name}, ${card.title} at ${c.name} (${c.industry}, ${c.employees} employees; ${c.team_setup}).`,
    `Situation: ${card.situation}`,
    `Current tools: ${card.current_tools}`,
    `Pains:\n${bullets(card.pains)}`,
    `Goals:\n${bullets(card.goals)}`,
    `Budget and buying process: ${card.budget_and_process}`,
    `Hidden objections:\n${objections || '- none'}`,
    `The buyer agrees to a next step only when: ${card.next_step_conditions}`,
  ].join('\n\n');
}

export function factsBlock(facts = {}, chunks = []) {
  const excerpts = chunks
    .map((ch) => `[${ch.metadata?.title || ch.metadata?.url || 'Website'}]\n${ch.content.trim()}`)
    .join('\n\n');
  return [
    facts.buyer_summary && `Summary: ${facts.buyer_summary}`,
    facts.pricing_rule && `Public pricing (the only prices a salesperson may quote): ${facts.pricing_rule}`,
    'Discounts: salespeople never offer discount amounts.',
    facts.top_competitors?.length && `Main competitors: ${facts.top_competitors.join(', ')}`,
    excerpts && `Excerpts from the approved product website, chosen for this call:\n\n${excerpts}`,
  ].filter(Boolean).join('\n\n');
}

export function modulesBlock(modules) {
  return modules.map((m) => `- M${m.sort_order}: ${m.title}`).join('\n');
}

/** Removes anything that could close or fake our transcript tags. */
const cleanTurn = (text) => String(text).replace(/<\/?\s*(learner_utterance|buyer|transcript)[^>]*>/gi, '');

export function transcriptMessage({ turns, mode, endReason, turnCap }) {
  const learner = turns.filter((t) => t.speaker === 'learner').length;
  const stages = turns.filter((t) => t.speaker !== 'learner').map((t) => t.meta?.stage).filter(Boolean);
  const lines = turns.map((t) => (t.speaker === 'learner'
    ? `<learner_utterance n="${t.turn_index + 1}">${cleanTurn(t.content)}</learner_utterance>`
    : `<buyer n="${t.turn_index + 1}">${cleanTurn(t.content)}</buyer>`));
  return [
    `Call details: ${mode} call; ${learner} salesperson message(s) of ${turnCap} allowed; it ended because ${END_TEXT[endReason] || 'it was finished'}.`,
    stages.length ? `Stages reported during the call: ${stages.join(' → ')}.` : '',
    '<transcript>',
    ...lines,
    '</transcript>',
    'Score this call now, following the rubric and the rules.',
  ].filter(Boolean).join('\n');
}

// ── Code checks ────────────────────────────────────────────────────────

/** Lower case, plain quotes and dashes, single spaces, no trailing punctuation. */
export function normaliseQuote(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[‘’‛`´]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'.,;:!?-]+|[\s"'.,;:!?-]+$/g, '')
    .trim();
}

export function quoteFound(quote, learnerTexts) {
  const q = normaliseQuote(quote);
  if (q.length < 3) return false;
  return learnerTexts.some((t) => normaliseQuote(t).includes(q));
}

/**
 * Validates one scoring run and keeps only what can be trusted.
 * @returns {{ run: object|null, errors: string[], unverifiedQuotes: number }}
 */
export function checkEvaluation(data, { dimensions, learnerTexts, objectionIds = [], modules = [] }) {
  const errors = [];
  const byKey = new Map();
  for (const d of data.dimensions || []) {
    const key = String(d.key || '').trim().toLowerCase();
    if (!byKey.has(key)) byKey.set(key, d);
  }
  let unverifiedQuotes = 0;
  const dims = [];
  for (const dim of dimensions) {
    const d = byKey.get(dim.key);
    if (!d) {
      errors.push(`missing dimension "${dim.key}"`);
      continue;
    }
    const score = Math.max(0, Math.min(100, Math.round(Number(d.score))));
    if (!Number.isFinite(score)) {
      errors.push(`no score for "${dim.key}"`);
      continue;
    }
    let quote = String(d.evidence_quote || '').trim();
    if (quote && !quoteFound(quote, learnerTexts)) {
      unverifiedQuotes += 1;
      quote = '';
    }
    dims.push({ key: dim.key, name: dim.name, score, evidence_quote: quote, reason: String(d.reason || '').trim() });
  }
  if (errors.length) return { run: null, errors, unverifiedQuotes };

  const known = new Set(objectionIds);
  const seen = new Set();
  const objections = (data.objections || []).filter((o) => {
    const id = String(o.objection_id || '').trim();
    if (!known.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  const bySort = new Map(modules.map((m) => [m.sort_order, m]));
  const recommended = [];
  for (const ref of data.recommended_modules || []) {
    const n = Number(String(ref).match(/(\d+)/)?.[1]);
    const m = bySort.get(n);
    if (m && !recommended.some((r) => r.id === m.id)) recommended.push({ id: m.id, sort_order: m.sort_order, title: m.title });
  }

  const clean = (list, max) => (list || []).map((s) => String(s).trim()).filter(Boolean).slice(0, max);
  return {
    run: {
      dimensions: dims,
      objections,
      factual_errors: (data.factual_errors || []).filter((e) => e.claim && e.correct_fact).slice(0, MAX_FACTUAL_ERRORS),
      strengths: clean(data.strengths, MAX_LIST),
      improvements: clean(data.improvements, MAX_LIST),
      recommended_modules: recommended.slice(0, MAX_MODULES),
      summary: String(data.summary || '').trim(),
    },
    errors: [],
    unverifiedQuotes,
  };
}

/** Index of the value closest to the target (first one on ties). */
function closestIndex(values, target) {
  let best = 0;
  for (let i = 1; i < values.length; i += 1) {
    if (Math.abs(values[i] - target) < Math.abs(values[best] - target)) best = i;
  }
  return best;
}

/**
 * Combines scoring runs (doc 09 step 6.1): median per dimension, evidence and
 * reason from a run that gave (or is closest to) that median, feedback from the
 * run whose overall is the median. With one run, that run as is.
 * @param {{ dimensions: {key,name,score,evidence_quote,reason}[], overall: number }[]} runs
 */
export function aggregateRuns(runs, dimensions) {
  if (!runs.length) throw new Error('No scoring runs to combine');
  const dimensionScores = dimensions.map((dim) => {
    const entries = runs.map((r) => r.dimensions.find((d) => d.key === dim.key));
    const scores = entries.map((e) => e.score);
    const mid = Math.round(median(scores));
    // Prefer a run with evidence among those closest to the median
    const ranked = entries
      .map((e, i) => ({ e, i, dist: Math.abs(e.score - mid) }))
      .sort((a, b) => a.dist - b.dist || Number(!a.e.evidence_quote) - Number(!b.e.evidence_quote) || a.i - b.i);
    const pick = ranked[0].e;
    return { key: dim.key, name: dim.name, score: mid, evidence_quote: pick.evidence_quote, reason: pick.reason, run_scores: scores };
  });
  const overall = computeOverall(dimensionScores, dimensions);
  const overalls = runs.map((r) => r.overall);
  const feedbackRun = closestIndex(overalls, median(overalls));
  return { dimensionScores, overall, feedbackRun, spread: Math.max(...overalls) - Math.min(...overalls) };
}

// ── Scoring ────────────────────────────────────────────────────────────

async function loadForScoring(sessionId) {
  return prisma.roleplay_sessions.findUnique({
    where: { id: sessionId },
    include: {
      turns: { orderBy: { turn_index: 'asc' } },
      persona: {
        include: {
          program: { include: { product: true, rubric_dimensions: { orderBy: { sort_order: 'asc' } } } },
        },
      },
    },
  });
}

export function isScorable(session) {
  const learnerTurns = session.turns.filter((t) => t.speaker === 'learner').length;
  if (session.status === 'active') return { ok: false, reason: 'The call is not finished yet.' };
  if (session.status !== 'finished') return { ok: false, reason: 'This call ended before any message, so there is nothing to score.' };
  if (learnerTurns < MIN_LEARNER_TURNS) {
    return { ok: false, reason: `Calls with fewer than ${MIN_LEARNER_TURNS} of your messages are not scored.` };
  }
  return { ok: true };
}

/** Published website excerpts closest to what the salesperson said (for checking claims). */
async function factChunks(productId, learnerTexts) {
  const query = learnerTexts.join('\n').slice(0, 3000);
  try {
    const [vector] = await embedTexts([query], 'RETRIEVAL_QUERY');
    return await hybridSearch({ productId, query, queryVector: vector, limit: FACT_CHUNKS });
  } catch (err) {
    logger.warn('Scoring: fact retrieval failed; scoring with the fact sheet only', { error: err.message });
    return [];
  }
}

/** Builds the scorer's input for a session. Exported for the calibration script. */
export async function scoringInput({ session, turnCap = 12 }) {
  const { persona } = session;
  const { program } = persona;
  const dimensions = program.rubric_dimensions;
  if (!dimensions.length) throw new Error('The program has no rubric dimensions (run npm run db:seed).');
  const learnerTexts = session.turns.filter((t) => t.speaker === 'learner').map((t) => t.content);
  const [chunks, modules] = await Promise.all([
    factChunks(program.product.id, learnerTexts),
    prisma.modules.findMany({
      where: { program_id: program.id, status: 'published' },
      select: { id: true, sort_order: true, title: true },
      orderBy: { sort_order: 'asc' },
    }),
  ]);
  const facts = loadProductData(program.product.slug, 'product', {});
  const prompt = loadPrompt(PROMPT.name, PROMPT.version);
  const system = renderPrompt(prompt.text, {
    product_name: program.product.name,
    counterpart: program.counterpart || 'buyer',
    rubric_block: rubricBlock(dimensions),
    buyer_block: scoringBuyerBlock(persona.card),
    facts_block: factsBlock(facts, chunks),
    modules_block: modulesBlock(modules),
  });
  const user = transcriptMessage({ turns: session.turns, mode: session.mode, endReason: session.end_reason, turnCap });
  return {
    system,
    messages: [{ role: 'user', content: user }],
    promptVersion: prompt.version,
    dimensions,
    learnerTexts,
    objectionIds: (persona.card.hidden_objections || []).map((o) => o.objection_id),
    modules,
    factChunkIds: chunks.map((c) => c.id),
  };
}

/** One scoring call plus code checks; retries once with the problem named. */
export async function scoreOnce({ route, input, userId = null }) {
  let messages = input.messages;
  let cost = 0;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { data, model, costUsd } = await callAI({
      route,
      system: input.system,
      messages,
      schema: evaluationSchema,
      schemaName: 'roleplay_evaluation',
      promptVersion: input.promptVersion,
      userId,
    });
    cost += costUsd;
    const { run, errors, unverifiedQuotes } = checkEvaluation(data, input);
    if (run) {
      return { ...run, overall: computeOverall(run.dimensions, input.dimensions), model, costUsd: cost, unverified_quotes: unverifiedQuotes };
    }
    if (attempt === 2) throw new Error(`Scoring output not usable: ${errors.join('; ')}`);
    messages = [
      ...input.messages,
      { role: 'assistant', content: JSON.stringify(data) },
      { role: 'user', content: `That scorecard is incomplete: ${errors.join('; ')}. Return the full scorecard again with every rubric dimension.` },
    ];
  }
  throw new Error('unreachable');
}

/**
 * Scores a finished session and stores the scorecard. Certification calls are
 * scored CERT_RUNS times: the first run alone (it writes the prompt cache), then
 * the rest in parallel (they read it). At least 2 successful runs are needed.
 */
export async function scoreSession(sessionId) {
  const session = await loadForScoring(sessionId);
  if (!session) throw new Error('Session not found');
  const check = isScorable(session);
  if (!check.ok) throw new Error(check.reason);

  const input = await scoringInput({ session });
  const certification = session.mode === 'certification';
  const route = certification ? 'score_certification' : 'score_practice';
  const runs = [await scoreOnce({ route, input, userId: session.user_id })];
  if (certification) {
    const rest = await Promise.allSettled(
      Array.from({ length: CERT_RUNS - 1 }, () => scoreOnce({ route, input, userId: session.user_id })),
    );
    for (const r of rest) {
      if (r.status === 'fulfilled') runs.push(r.value);
      else logger.warn('Certification scoring run failed', { sessionId, error: r.reason?.message });
    }
    if (runs.length < 2) throw new Error('Not enough scoring runs succeeded; please try again.');
  }

  const agg = aggregateRuns(runs, input.dimensions);
  const fb = runs[agg.feedbackRun];
  const costUsd = runs.reduce((s, r) => s + r.costUsd, 0);
  const evaluation = await prisma.evaluations.update({
    where: { session_id: sessionId },
    data: {
      status: 'done',
      error: null,
      dimension_scores: agg.dimensionScores,
      overall: agg.overall,
      feedback: {
        summary: fb.summary,
        strengths: fb.strengths,
        improvements: fb.improvements,
        factual_errors: fb.factual_errors,
        objections: fb.objections,
        recommended_modules: fb.recommended_modules,
      },
      runs: runs.map((r) => ({
        model: r.model,
        overall: r.overall,
        scores: Object.fromEntries(r.dimensions.map((d) => [d.key, d.score])),
        unverified_quotes: r.unverified_quotes,
        cost_usd: r.costUsd,
      })),
      model: fb.model,
      prompt_version: input.promptVersion,
      cost_usd: costUsd,
    },
  });
  logger.info('Roleplay scored', { sessionId, mode: session.mode, overall: agg.overall, runs: runs.length, spread: agg.spread, costUsd });
  return { evaluation, session };
}

const inFlight = new Set();

/**
 * Starts scoring in the background unless a scorecard exists or is being made.
 * force: score again although a scorecard exists (admins, for calibration).
 * onScored: called after a successful scoring (certificate check).
 * @returns {Promise<object|null>} the evaluation row (pending, done or failed)
 */
export async function startScoring(sessionId, { force = false, onScored = null } = {}) {
  const existing = await prisma.evaluations.findUnique({ where: { session_id: sessionId } });
  if (existing) {
    const stale = existing.status === 'pending' && Date.now() - existing.updated_at.getTime() > STALE_PENDING_MS;
    if (existing.status === 'pending' && !stale) return existing;
    if (existing.status === 'done' && !force) return existing;
  }
  if (inFlight.has(sessionId)) return existing;

  let row;
  try {
    row = existing
      ? await prisma.evaluations.update({ where: { id: existing.id }, data: { status: 'pending', error: null } })
      : await prisma.evaluations.create({ data: { session_id: sessionId, status: 'pending' } });
  } catch (err) {
    if (err.code === 'P2002') return prisma.evaluations.findUnique({ where: { session_id: sessionId } }); // started by another request
    throw err;
  }

  inFlight.add(sessionId);
  scoreSession(sessionId)
    .then(async ({ evaluation, session }) => {
      // A failure after scoring (e.g. issuing the certificate) must not mark the scorecard failed
      try {
        if (onScored) await onScored({ evaluation, session });
      } catch (err) {
        logger.error('After-scoring step failed', { sessionId, error: err.message });
      }
    })
    .catch(async (err) => {
      logger.error('Roleplay scoring failed', { sessionId, error: err.message });
      await prisma.evaluations
        .update({ where: { session_id: sessionId }, data: { status: 'failed', error: err.message.slice(0, 500) } })
        .catch(() => {});
    })
    .finally(() => inFlight.delete(sessionId));
  return row;
}
