/**
 * "Build academy" (G3a): one action that runs every AI step of the course that is
 * allowed right now, in order, and stops at each human approval:
 *
 *   1. outline    when the program has no modules           → wait: approve the outline
 *   2. lessons    every unwritten lesson of approved modules → wait: approve lessons, publish modules
 *   3. questions  question pools of published modules        → wait: approve the questions
 *
 * Pressing it again after an approval continues from there. Nothing is approved
 * or published here (doc 13, approvals rule), and written lessons are never
 * rewritten: only lessons with no text yet are written, so a reviewer's edits to a
 * draft stay. The run state and live progress are kept in products.onboarding.academy.
 */
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { getRemainingCreditUsd } from '../../ai/openrouter.js';
import AppError from '../../utils/AppError.js';
import { budgetHeadroom } from '../../ai/budget.js';
import { BudgetExceededError } from '../../ai/errors.js';
import { assertBalanceAboveFloor } from '../../utils/bulkJob.js';
import { enqueue } from '../../queues/enqueue.js';
import { QUEUES } from '../../queues/index.js';
import { generateCourseOutline } from './outline.service.js';
import { writeLesson } from './lesson.service.js';
import { mapModuleChunks } from './courseState.service.js';
import { buildModulePool, lessonPoolStep, questionsPerLesson } from '../quiz/questionPool.service.js';
import { isStepBusy, setStepState } from '../products/onboarding.service.js';

export const ACADEMY_STEP = 'academy';

/** Rough Tier 3 cost per item, measured on MeraWork (doc 13 section 3). USD. */
export const ACADEMY_COST = Object.freeze({ outline: 0.4, lesson: 0.1, questionWrite: 0.1, questionCheck: 0.002 });

const MAX_ERRORS_IN_A_ROW = 5;

/**
 * What Build academy would do now, and what waits for a person. Pure.
 * @param {object} p
 * @param {{ id: string, title: string, sort_order: number, status: string,
 *           lessons: { id: string, title: string, status: string, has_text: boolean }[] }[]} p.modules
 * @param {Record<string, Record<string, number>>} [p.questionCounts] lessonId → { status: count }
 */
export function planAcademy({ modules, questionCounts = {} }) {
  const todo = { outline: false, lessons: [], pools: [] };
  const waiting = { outline: 0, lessons: 0, publish: [], questions: 0, flagged: 0 };

  if (!modules.length) todo.outline = true;

  for (const m of modules) {
    const lessons = m.lessons || [];
    if (m.status === 'draft') {
      waiting.outline += 1;
      continue;
    }
    if (m.status === 'outline_approved') {
      for (const l of lessons) {
        if (l.status !== 'approved' && !l.has_text) todo.lessons.push({ moduleId: m.id, lessonId: l.id, module: m.sort_order, title: l.title });
        else if (l.status === 'draft') waiting.lessons += 1;
      }
      if (lessons.length && lessons.every((l) => l.status === 'approved')) waiting.publish.push({ moduleId: m.id, module: m.sort_order, title: m.title });
      continue;
    }
    if (m.status === 'published') {
      const approved = lessons.filter((l) => l.status === 'approved');
      const perLesson = questionsPerLesson(approved.length);
      for (const l of approved) {
        const counts = questionCounts[l.id] || {};
        const step = lessonPoolStep(counts, { perLesson });
        if (step !== 'skip') todo.pools.push({ moduleId: m.id, lessonId: l.id, module: m.sort_order, title: l.title, step });
        waiting.questions += counts.checked || 0;
        waiting.flagged += counts.flagged || 0;
      }
    }
  }

  const writes = todo.pools.filter((p) => p.step === 'write').length;
  const estimate = {
    outline: todo.outline ? ACADEMY_COST.outline : 0,
    lessons: round(todo.lessons.length * ACADEMY_COST.lesson),
    questions: round(writes * ACADEMY_COST.questionWrite + (todo.pools.length - writes) * ACADEMY_COST.questionCheck),
  };
  estimate.total = round(estimate.outline + estimate.lessons + estimate.questions);

  const hasWork = todo.outline || todo.lessons.length > 0 || todo.pools.length > 0;
  const hasWaiting = waiting.outline > 0 || waiting.lessons > 0 || waiting.publish.length > 0 || waiting.questions > 0 || waiting.flagged > 0;
  let stage;
  if (todo.outline) stage = 'outline';
  else if (waiting.outline) stage = 'approve_outline';
  else if (todo.lessons.length) stage = 'lessons';
  else if (todo.pools.length) stage = 'questions';
  else if (hasWaiting) stage = 'review';
  else stage = 'done';

  return { stage, canRun: hasWork, todo, waiting, estimate };
}

/** Modules, lessons and question counts of a program, in the shape planAcademy reads. */
async function snapshot(programId) {
  const modules = await prisma.modules.findMany({
    where: { program_id: programId },
    orderBy: { sort_order: 'asc' },
    select: {
      id: true,
      title: true,
      sort_order: true,
      status: true,
      lessons: { orderBy: { sort_order: 'asc' }, select: { id: true, title: true, status: true, content_md: true } },
    },
  });
  const grouped = await prisma.questions.groupBy({
    by: ['lesson_id', 'status'],
    where: { module: { program_id: programId } },
    _count: { _all: true },
  });
  const questionCounts = {};
  for (const g of grouped) {
    if (!g.lesson_id) continue;
    (questionCounts[g.lesson_id] ||= {})[g.status] = g._count._all;
  }
  return {
    modules: modules.map((m) => ({
      ...m,
      lessons: m.lessons.map(({ content_md: text, ...l }) => ({ ...l, has_text: Boolean(text?.trim()) })),
    })),
    questionCounts,
  };
}

/**
 * Plan, last run, today's budget headroom and, when the AI has work and no run is
 * active, the OpenRouter credit against the ATS floor (the same check that refuses
 * the run), so the screen can warn before the button is pressed.
 */
export async function academyStatus(program) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: program.product_id }, select: { onboarding: true } });
  const plan = planAcademy(await snapshot(program.id));
  const run = product.onboarding?.[ACADEMY_STEP] || null;
  let budget = null;
  try {
    budget = await budgetHeadroom();
  } catch (err) {
    logger.warn('Budget headroom unavailable', { error: err.message });
  }
  let credit = null;
  if (plan.canRun && !isStepBusy(run)) {
    try {
      const left = await getRemainingCreditUsd();
      const floor = config.ai.atsBalanceFloorUsd;
      credit = { left: Math.round(left * 100) / 100, floor, enough: left >= plan.estimate.total + floor };
    } catch (err) {
      logger.warn('OpenRouter credit unavailable', { error: err.message });
    }
  }
  return { plan, run, budget, credit };
}

/** Queues a run. Refuses while one is queued or running, or when there is nothing the AI can do now. */
export async function startAcademy({ program, user }) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: program.product_id }, select: { id: true, onboarding: true } });
  if (isStepBusy(product.onboarding?.[ACADEMY_STEP])) throw new AppError('Build academy is already running. Wait for it to finish, or stop it.', 409);
  const plan = planAcademy(await snapshot(program.id));
  if (!plan.canRun) {
    throw new AppError(
      plan.stage === 'done'
        ? 'The academy is complete: nothing left to write.'
        : 'Nothing for the AI to do until the waiting approvals are done.',
      409,
    );
  }
  const jobId = await enqueue(
    QUEUES.GENERATE,
    'academy',
    { programId: program.id, userId: user.id },
    { jobId: `academy-${program.id}-${Date.now()}`, attempts: 1 },
  );
  await setStepState(product.id, ACADEMY_STEP, {
    state: 'queued',
    job_id: jobId,
    queued_at: new Date().toISOString(),
    started_at: null,
    finished_at: null,
    stop_requested: false,
    progress: null,
    result: null,
    error: null,
    by: user.id,
  });
  return { jobId, estimate: plan.estimate };
}

/** Asks a running build to stop after the item in progress. */
export async function stopAcademy({ program }) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: program.product_id }, select: { id: true, onboarding: true } });
  const run = product.onboarding?.[ACADEMY_STEP];
  if (!isStepBusy(run)) throw new AppError('Build academy is not running.', 409);
  await setStepState(product.id, ACADEMY_STEP, { stop_requested: true });
  return { stopping: true };
}

async function stopRequested(productId) {
  const p = await prisma.products.findUnique({ where: { id: productId }, select: { onboarding: true } });
  return Boolean(p?.onboarding?.[ACADEMY_STEP]?.stop_requested);
}

const isBudgetError = (err) => err instanceof BudgetExceededError || err?.name === 'BudgetExceededError';

/**
 * Worker entry (queue "generate", job "academy"). Runs the outline, or the
 * lessons, then the question pools, and records progress after every item.
 * Ends as done, stopped (on request or at the spending cap) or failed.
 */
export async function runAcademyJob(job) {
  const { programId, userId = null } = job.data;
  const program = await prisma.programs.findUniqueOrThrow({ where: { id: programId } });
  const productId = program.product_id;
  const startedAt = new Date().toISOString();
  const result = { outline: null, lessons: { written: 0, failed: [] }, questions: { lessons: 0, written: 0, checked: 0, flagged: 0, failed: [] }, costUsd: 0 };
  let progress = { phase: 'starting', done: 0, total: 0, current: null };

  // Saves run one after another, so an older snapshot never lands after a newer one
  let chain = Promise.resolve();
  const save = (patch = {}) => {
    const state = { progress, result: structuredClone(result), cost_usd: round(result.costUsd), heartbeat_at: new Date().toISOString(), ...patch };
    chain = chain
      .then(async () => {
        await setStepState(productId, ACADEMY_STEP, state);
        if (job.updateProgress) await job.updateProgress(state.progress).catch(() => {});
      })
      .catch((err) => logger.warn('Build academy: progress not saved', { error: err.message }));
    return chain;
  };
  const finish = async (state, extra = {}) => {
    progress = { ...progress, current: null };
    await save({ state, finished_at: new Date().toISOString(), ...extra });
  };

  await setStepState(productId, ACADEMY_STEP, { state: 'running', started_at: startedAt, error: null, stop_reason: null });

  try {
    const plan = planAcademy(await snapshot(programId));
    if (!plan.canRun) return finish('done', { stop_reason: 'Nothing for the AI to do.' }).then(() => result);
    await assertBalanceAboveFloor(plan.estimate.total);

    // 1. Outline. Lessons need an approved outline, so a run that writes the outline ends here.
    if (plan.todo.outline) {
      progress = { phase: 'outline', done: 0, total: 1, current: 'Course outline' };
      await save();
      const r = await generateCourseOutline({ programId, userId });
      result.outline = { modules: r.modules, lessons: r.lessons, warnings: r.warnings.length };
      result.costUsd += r.costUsd || 0;
      progress = { ...progress, done: 1 };
      return finish('done', { stop_reason: 'Outline written: approve it in the course below, then build again.' }).then(() => result);
    }

    // 2. Lessons with no text yet, module by module.
    let errorsInARow = 0;
    const lessons = plan.todo.lessons;
    progress = { phase: 'lessons', done: 0, total: lessons.length, current: null };
    for (const [i, l] of lessons.entries()) {
      if (await stopRequested(productId)) return finish('stopped', { stop_reason: 'Stopped on request.' }).then(() => result);
      progress = { ...progress, done: i, current: `Module ${l.module}: ${l.title}` };
      await save();
      try {
        const r = await writeLesson({ lessonId: l.lessonId, userId });
        result.costUsd += r.costUsd || 0;
        result.lessons.written += r.skipped ? 0 : 1;
        errorsInARow = 0;
      } catch (err) {
        if (isBudgetError(err)) return finish('stopped', { stop_reason: `${err.message} Build again to continue.` }).then(() => result);
        result.lessons.failed.push({ module: l.module, title: l.title, error: err.message.slice(0, 300) });
        errorsInARow += 1;
        if (errorsInARow >= MAX_ERRORS_IN_A_ROW) throw new Error(`Stopped after ${MAX_ERRORS_IN_A_ROW} errors in a row. Last: ${err.message}`);
      }
      // Map the module's chunks once its last lesson in this run is written
      if (lessons[i + 1]?.moduleId !== l.moduleId) await mapModuleChunks(l.moduleId);
    }
    progress = { ...progress, done: lessons.length };

    // 3. Question pools of published modules (written and checked; approval stays with a person).
    const moduleIds = [...new Set(plan.todo.pools.map((p) => p.moduleId))];
    const pools = plan.todo.pools;
    progress = { phase: 'questions', done: 0, total: pools.length, current: null };
    for (const moduleId of moduleIds) {
      if (await stopRequested(productId)) return finish('stopped', { stop_reason: 'Stopped on request.' }).then(() => result);
      const first = pools.find((p) => p.moduleId === moduleId);
      progress = { ...progress, current: `Module ${first.module} questions` };
      await save();
      try {
        const r = await buildModulePool({
          moduleId,
          userId,
          onLesson: (e) => {
            if (e.skipped) return;
            progress = { ...progress, done: progress.done + 1, current: `Module ${first.module}: ${e.lesson.title}` };
            if (e.error) result.questions.failed.push({ module: first.module, title: e.lesson.title, error: String(e.error).slice(0, 300) });
            else {
              result.questions.lessons += 1;
              result.questions.written += e.written || 0;
              result.questions.checked += e.checked || 0;
              result.questions.flagged += e.flagged || 0;
            }
            save().catch(() => {});
          },
        });
        result.costUsd += r.costUsd || 0;
      } catch (err) {
        if (isBudgetError(err)) return finish('stopped', { stop_reason: `${err.message} Build again to continue.` }).then(() => result);
        result.questions.failed.push({ module: first.module, title: '(module)', error: err.message.slice(0, 300) });
      }
    }
    progress = { ...progress, done: pools.length };

    const failed = result.lessons.failed.length + result.questions.failed.length;
    return finish('done', { stop_reason: failed ? `${failed} item(s) failed; build again to retry them.` : null }).then(() => result);
  } catch (err) {
    logger.error('Build academy failed', { programId, error: err.message });
    await finish('failed', { error: err.message.slice(0, 1000) });
    throw err;
  }
}

function round(n) {
  return Math.round(n * 10000) / 10000;
}
