/**
 * Roleplay sessions (doc 09 steps 5.2–5.3, doc 08 section 2).
 *
 * Gates (decided in the plan's learner journey, doc 09 section 10):
 *  - practice opens when every module is complete (program setting
 *    practice_requires_course, default true); limit per learner per day
 *  - certification opens when every module is complete; only approved
 *    certification personas; Tier 2; limit per learner per day
 *  - admins can try any persona that is not retired, in either mode; their
 *    sessions are marked is_preview and never count towards a certificate
 *
 * A turn = one salesperson message and the buyer's streamed reply. Both are
 * stored only after the reply succeeded, so a failed call costs the learner
 * nothing. The buyer's reply to the last allowed message closes the call;
 * the buyer can also close it (next step agreed, or call ended).
 * A finished call is scored in the background (services/scoring); a passed
 * certification call can issue the certificate.
 */
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { REVIEW_ROLES } from '../../config/roles.js';
import { canAccessProduct } from '../users/policy.js';
import { assertCanReviewLearner } from '../users/access.service.js';
import { isScorable, startScoring } from '../scoring/evaluation.service.js';
import { issueCertificateIfEligible } from '../scoring/certificate.service.js';
import { InvalidOutputError, ProviderError } from '../../ai/errors.js';
import AppError from '../../utils/AppError.js';
import { istPeriodStart } from '../../utils/time.js';
import { publicPersona } from '../../ai/schemas/persona.js';
import { programView } from '../learner/progress.service.js';
import { loadProductData } from '../products/productData.js';
import { buildPersona, PERSONA_DIMENSIONS } from './persona.service.js';
import { buyerSystemPrompt, buyerTurn, toMessages } from './buyer.js';

const isReviewer = (user) => REVIEW_ROLES.includes(user.role);
/** Admin of the session's product (G1: product managers only for their assigned products). */
const isSessionAdmin = (user, session) => canAccessProduct(user, session.persona.program.product);
const sessionMaxMs = () => config.limits.roleplaySessionHours * 3600 * 1000;

/** After scoring: a learner's certification call may complete the certificate. */
async function afterScored({ session }) {
  if (session.mode === 'certification' && !session.is_preview) {
    await issueCertificateIfEligible(session.user_id, session.persona.program_id);
  }
}

/** Starts scoring a finished call in the background, if it is long enough. Never throws. */
export async function scoreInBackground(sessionId, { force = false } = {}) {
  try {
    const session = await prisma.roleplay_sessions.findUnique({ where: { id: sessionId }, include: { turns: { select: { speaker: true } } } });
    if (!session || !isScorable(session).ok) return null;
    return await startScoring(sessionId, { force, onScored: afterScored });
  } catch (err) {
    logger.error('Could not start scoring', { sessionId, error: err.message });
    return null;
  }
}

/** Pure gate rules, unit-tested. */
export function roleplayGates({ totals, settings = {}, admin = false }) {
  const courseComplete = totals.modules > 0 && totals.modulesComplete === totals.modules;
  const practiceNeedsCourse = settings.practice_requires_course !== false;
  return {
    courseComplete,
    practiceOpen: admin || !practiceNeedsCourse || courseComplete,
    certificationOpen: admin || courseComplete,
    certRequired: Number(settings.cert_required_personas) || 1,
  };
}

/** Sessions of this mode started today that got at least one reply (failed starts do not count). */
async function sessionsToday(userId, mode) {
  return prisma.roleplay_sessions.count({
    where: { user_id: userId, mode, started_at: { gte: istPeriodStart('day') }, turns: { some: {} } },
  });
}

/** Unfinished sessions past the time limit are closed as expired. */
async function expireOldSessions(userId) {
  await prisma.roleplay_sessions.updateMany({
    where: { user_id: userId, status: 'active', started_at: { lt: new Date(Date.now() - sessionMaxMs()) } },
    data: { status: 'finished', end_reason: 'expired', ended_at: new Date() },
  });
}

function sessionSummary(s) {
  return {
    id: s.id,
    mode: s.mode,
    status: s.status,
    stage: s.stage,
    end_reason: s.end_reason,
    is_preview: s.is_preview,
    started_at: s.started_at,
    ended_at: s.ended_at,
    persona: publicPersona(s.persona),
    turns: s._count?.turns ?? 0,
    scoring: s.evaluation?.status || null,
    score: s.evaluation?.status === 'done' && s.evaluation.overall !== null ? Number(s.evaluation.overall) : null,
  };
}

/** Everything the learner's Roleplay page needs. */
export async function roleplayHub(user, programId) {
  const view = await programView(user, programId);
  const admin = view.isAdmin;
  const gates = roleplayGates({ totals: view.totals, settings: view.program.settings, admin });
  await expireOldSessions(user.id);

  const [listed, mine, segments, practiceUsed, certUsed, sessions] = await Promise.all([
    prisma.personas.findMany({
      where: { program_id: programId, status: admin ? { in: ['approved', 'draft'] } : 'approved' },
      orderBy: { created_at: 'asc' },
    }),
    prisma.personas.findMany({
      where: { program_id: programId, status: 'auto', created_by: user.id },
      orderBy: { created_at: 'desc' },
      take: 10,
    }),
    prisma.product_segments.findMany({
      where: { product_id: view.program.product.id, status: 'approved', dimension: { in: PERSONA_DIMENSIONS } },
      select: { dimension: true, name: true },
      orderBy: [{ dimension: 'asc' }, { name: 'asc' }],
    }),
    sessionsToday(user.id, 'practice'),
    sessionsToday(user.id, 'certification'),
    prisma.roleplay_sessions.findMany({
      where: { user_id: user.id, persona: { program_id: programId } },
      include: { persona: true, _count: { select: { turns: true } }, evaluation: { select: { status: true, overall: true } } },
      orderBy: { started_at: 'desc' },
      take: 20,
    }),
  ]);

  const options = {};
  for (const d of PERSONA_DIMENSIONS) options[d] = segments.filter((s) => s.dimension === d).map((s) => s.name);

  return {
    program: { id: view.program.id, name: view.program.name, product: view.program.product },
    ...gates,
    // Admins: locks and approvals do not apply, sessions are previews
    preview: admin,
    totals: view.totals,
    turnCap: config.limits.roleplayTurnCap,
    usage: {
      practice: { used: practiceUsed, limit: config.limits.practiceRoleplaysPerDay },
      certification: { used: certUsed, limit: config.limits.certificationRoleplaysPerDay },
    },
    certificationPersonas: listed.filter((p) => p.is_certification).map(publicPersona),
    practicePersonas: listed.filter((p) => !p.is_certification).map(publicPersona),
    myPracticePersonas: mine.map(publicPersona),
    options,
    sessions: sessions.map(sessionSummary),
  };
}

/** A learner builds (or reuses) a practice buyer from a segment combination. */
export async function createPracticePersona(user, programId, spec) {
  const view = await programView(user, programId);
  const gates = roleplayGates({ totals: view.totals, settings: view.program.settings, admin: view.isAdmin });
  if (!gates.practiceOpen) throw new AppError('Practice opens when every module is complete.', 403);
  try {
    const { persona, reused } = await buildPersona({ programId, spec, kind: 'practice', userId: user.id });
    return { persona: publicPersona(persona), reused };
  } catch (err) {
    if (err instanceof InvalidOutputError || err instanceof ProviderError) {
      logger.error('Practice persona build failed', { error: err.message });
      throw new AppError('We could not create this buyer just now. Please try again in a minute.', 502);
    }
    throw err;
  }
}

export async function startSession(user, { personaId, mode }) {
  const persona = await prisma.personas.findFirst({ where: { id: personaId, organization_id: user.organization_id } });
  if (!persona || persona.status === 'retired') throw new AppError('Buyer not found.', 404);
  const view = await programView(user, persona.program_id); // enrolment check
  const admin = view.isAdmin;
  const gates = roleplayGates({ totals: view.totals, settings: view.program.settings, admin });

  if (!admin) {
    if (mode === 'certification') {
      if (!gates.certificationOpen) throw new AppError('Certification opens when every module is complete.', 403);
      if (!persona.is_certification || persona.status !== 'approved') throw new AppError('This buyer is not used for certification.', 400);
    } else {
      if (!gates.practiceOpen) throw new AppError('Practice opens when every module is complete.', 403);
      if (persona.is_certification) throw new AppError('Certification buyers are met only in certification.', 400);
      if (!['approved', 'auto'].includes(persona.status)) throw new AppError('This buyer is not available yet.', 400);
    }
  }
  const limit = mode === 'certification' ? config.limits.certificationRoleplaysPerDay : config.limits.practiceRoleplaysPerDay;
  if ((await sessionsToday(user.id, mode)) >= limit) {
    throw new AppError(`You have reached today's limit of ${limit} ${mode} roleplays. It resets at midnight IST.`, 429);
  }

  await expireOldSessions(user.id);
  const session = await prisma.roleplay_sessions.create({
    data: { user_id: user.id, persona_id: persona.id, mode, is_preview: admin },
  });
  return { sessionId: session.id };
}

async function loadSession(user, sessionId, { forWrite = false } = {}) {
  const session = await prisma.roleplay_sessions.findFirst({
    where: { id: sessionId, persona: { organization_id: user.organization_id } },
    include: {
      persona: { include: { program: { include: { product: true } } } },
      turns: { orderBy: { turn_index: 'asc' } },
      user: { select: { id: true, name: true } },
    },
  });
  // Reviewers may read sessions in their scope (G1: sales managers their teams, product
  // managers their products, organisation admins everyone); only the owner may talk
  if (!session || (session.user_id !== user.id && (forWrite || !isReviewer(user)))) throw new AppError('Roleplay not found.', 404);
  if (session.user_id !== user.id) {
    await assertCanReviewLearner(user, { learnerId: session.user_id, learnerOrgId: session.persona.organization_id, productId: session.persona.program.product_id })
      .catch(() => { throw new AppError('Roleplay not found.', 404); });
  }
  return session;
}

function sessionView(session) {
  const learnerTurns = session.turns.filter((t) => t.speaker === 'learner').length;
  return {
    session: {
      id: session.id,
      mode: session.mode,
      status: session.status,
      stage: session.stage,
      end_reason: session.end_reason,
      is_preview: session.is_preview,
      started_at: session.started_at,
      ended_at: session.ended_at,
      learnerTurns,
      turnCap: config.limits.roleplayTurnCap,
      user: session.user,
      programId: session.persona.program_id,
    },
    persona: publicPersona(session.persona),
    turns: session.turns.map((t) => ({ id: t.id, turn_index: t.turn_index, speaker: t.speaker, content: t.content, stage: t.meta?.stage || null })),
  };
}

export async function getSession(user, sessionId) {
  return sessionView(await loadSession(user, sessionId));
}

/**
 * Sends one salesperson message and streams the buyer's reply through onDelta.
 * @returns {Promise<{ turn, session }>}
 */
export async function sendTurn({ user, sessionId, text, onDelta, signal }) {
  const session = await loadSession(user, sessionId, { forWrite: true });
  if (session.status !== 'active') throw new AppError('This roleplay has ended. Start a new one to continue practising.', 409);
  if (Date.now() - session.started_at.getTime() > sessionMaxMs()) {
    await prisma.roleplay_sessions.update({ where: { id: session.id }, data: { status: 'finished', end_reason: 'expired', ended_at: new Date() } });
    throw new AppError('This roleplay has timed out. Start a new one.', 409);
  }
  const cap = config.limits.roleplayTurnCap;
  const learnerTurns = session.turns.filter((t) => t.speaker === 'learner').length;
  if (learnerTurns >= cap) throw new AppError('This roleplay has reached its message limit.', 409);
  const isLast = learnerTurns + 1 >= cap;

  const { persona } = session;
  const facts = loadProductData(persona.program.product, 'product', {});
  const { system, promptVersion } = buyerSystemPrompt({ program: persona.program, product: persona.program.product, persona, facts });

  const result = await buyerTurn({
    mode: session.mode,
    system,
    promptVersion,
    history: toMessages(session.turns),
    learnerText: text,
    isLast,
    userId: user.id,
    onDelta,
    signal,
  });

  const stage = result.stage || session.stage;
  let end = null;
  if (result.outcome === 'next_step') end = 'next_step';
  else if (result.outcome === 'ended') end = 'buyer_ended';
  else if (isLast) end = 'turn_cap';

  const next = session.turns.length;
  const [, buyer, updated] = await prisma.$transaction([
    prisma.roleplay_turns.create({ data: { session_id: session.id, turn_index: next, speaker: 'learner', content: text } }),
    prisma.roleplay_turns.create({
      data: {
        session_id: session.id,
        turn_index: next + 1,
        speaker: 'counterpart',
        content: result.reply,
        meta: { stage: result.stage, outcome: result.outcome, model: result.model, state_line: result.hasState },
      },
    }),
    prisma.roleplay_sessions.update({
      where: { id: session.id },
      data: { stage, ...(end ? { status: 'finished', end_reason: end, ended_at: new Date() } : {}) },
    }),
  ]);
  if (end) void scoreInBackground(session.id);

  return {
    turn: { id: buyer.id, turn_index: buyer.turn_index, speaker: 'counterpart', content: buyer.content, stage: result.stage },
    session: { status: updated.status, stage: updated.stage, end_reason: updated.end_reason, learnerTurns: learnerTurns + 1, turnCap: cap },
  };
}

/** The learner ends the call. A call with no messages is recorded as abandoned. */
export async function finishSession(user, sessionId) {
  const session = await loadSession(user, sessionId, { forWrite: true });
  if (session.status === 'active') {
    await prisma.roleplay_sessions.update({
      where: { id: session.id },
      data: session.turns.length
        ? { status: 'finished', end_reason: 'learner_ended', ended_at: new Date() }
        : { status: 'abandoned', end_reason: 'learner_ended', ended_at: new Date() },
    });
    if (session.turns.length) void scoreInBackground(session.id);
  }
  return getSession(user, sessionId);
}

/**
 * The scorecard of a call (doc 08: GET /evaluations/{id}). Opening a finished,
 * unscored call of one's own starts scoring (covers expired calls and restarts).
 * Learners do not see the hidden-objection list of a certification buyer, so the
 * certification call stays unseen for retries.
 */
export async function getEvaluation(user, sessionId) {
  const session = await loadSession(user, sessionId);
  const own = session.user_id === user.id;
  const scorable = isScorable(session);
  let evaluation = await prisma.evaluations.findUnique({ where: { session_id: session.id } });
  const stale = evaluation?.status === 'pending' && Date.now() - evaluation.updated_at.getTime() > 10 * 60 * 1000;
  if (scorable.ok && own && (!evaluation || stale)) {
    evaluation = (await scoreInBackground(session.id)) || evaluation;
  }
  return { scorable: scorable.ok, reason: scorable.ok ? null : scorable.reason, evaluation: evaluationView(evaluation, { session, user }) };
}

/** Scores again: the owner after a failure; reviewers (admins) also to re-check a done scorecard (calibration). */
export async function rescore(user, sessionId) {
  const session = await loadSession(user, sessionId);
  const scorable = isScorable(session);
  if (!scorable.ok) throw new AppError(scorable.reason, 409);
  const existing = await prisma.evaluations.findUnique({ where: { session_id: session.id } });
  const force = isSessionAdmin(user, session);
  if (session.user_id !== user.id && !force) throw new AppError('Roleplay not found.', 404);
  if (existing?.status === 'done' && !force) throw new AppError('This call is already scored.', 409);
  const evaluation = await scoreInBackground(session.id, { force });
  return { evaluation: evaluationView(evaluation, { session, user }) };
}

export function evaluationView(e, { session, user }) {
  if (!e) return null;
  const reviewer = isReviewer(user) && session.user_id !== user.id;
  // A learner's own certification call never shows the hidden objections, even when the
  // learner is a sales manager; admin previews and other people's calls (reviewers) do
  const hideObjections = session.mode === 'certification' && session.user_id === user.id && !session.is_preview;
  const feedback = { ...(e.feedback || {}) };
  if (hideObjections) delete feedback.objections;
  const passMark = Number(session.persona?.program?.settings?.overall_pass_mark) || 80;
  return {
    id: e.id,
    status: e.status,
    error: e.status === 'failed' ? 'Scoring did not finish. Please try again in a minute.' : null,
    overall: e.overall === null ? null : Number(e.overall),
    passMark,
    band: e.overall === null ? null : Number(e.overall) >= passMark ? 'ready' : 'training_required',
    dimensions: e.dimension_scores || [],
    feedback,
    mode: session.mode,
    // Run-to-run spread, for reviewers checking scoring consistency
    runs: isReviewer(user) ? (e.runs || []).map((r) => ({ overall: r.overall, scores: r.scores, model: r.model })) : undefined,
    model: isReviewer(user) ? e.model : undefined,
    reviewer,
    updated_at: e.updated_at,
  };
}

/** Thumbs up/down on a buyer reply (doc 08: feedback on a roleplay turn). */
export async function rateTurn({ user, turnId, rating, comment = null }) {
  const turn = await prisma.roleplay_turns.findFirst({
    where: { id: turnId, speaker: 'counterpart', session: { user_id: user.id } },
  });
  if (!turn) throw new AppError('Reply not found.', 404);
  await prisma.feedback.create({ data: { user_id: user.id, target_type: 'roleplay_turn', target_id: turn.id, rating, comment } });
  return { ok: true };
}
