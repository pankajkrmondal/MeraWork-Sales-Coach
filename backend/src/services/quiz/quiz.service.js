/**
 * Module quiz (Road-Map doc 09 step 4.3; doc 10 B10: 80% pass mark, strict order).
 *  - opens when every lesson of the unlocked module is read
 *  - 10 questions drawn from the verified pool, covering every concept, unseen first
 *  - options shuffled per attempt; the answer is stored as text, graded in code
 *  - a failed attempt lists weak concepts and the lessons to go through again;
 *    a retry opens only after those lessons are marked complete again
 * Runtime AI cost: $0.
 */
import crypto from 'node:crypto';
import prisma from '../../config/database.js';
import logger from '../../config/logger.js';
import AppError from '../../utils/AppError.js';
import { shuffleOptions } from './shuffle.js';
import { programView } from '../learner/progress.service.js';

export const QUIZ_SIZE = 10;
const OPEN_ATTEMPT_MS = 2 * 60 * 60 * 1000; // an unsubmitted attempt can be resumed for 2 hours
const LOW_POOL = 15; // fewer unseen questions than this: the pool needs topping up (doc 09 step 4.4)

const shuffled = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Picks `size` questions round-robin across concepts, unseen ones first, so
 * every concept is tested and repeats come last.
 */
export function drawQuestions(pool, { seenIds = new Set(), size = QUIZ_SIZE } = {}) {
  const byConcept = new Map();
  for (const q of shuffled(pool)) {
    const list = byConcept.get(q.concept_id) || [];
    list.push(q);
    byConcept.set(q.concept_id, list);
  }
  for (const list of byConcept.values()) list.sort((a, b) => Number(seenIds.has(a.id)) - Number(seenIds.has(b.id)));
  const queues = shuffled([...byConcept.values()]);
  const picked = [];
  // First pass takes unseen questions only; later passes allow repeats if the pool runs short
  for (const allowSeen of [false, true]) {
    let progress = true;
    while (picked.length < size && progress) {
      progress = false;
      for (const q of queues) {
        if (picked.length >= size) break;
        const i = q.findIndex((x) => allowSeen || !seenIds.has(x.id));
        if (i >= 0) {
          picked.push(q.splice(i, 1)[0]);
          progress = true;
        }
      }
    }
  }
  return shuffled(picked);
}

/**
 * Grades answers in code.
 * @param {{ question_id, options_order: number[] }[]} attemptQuestions
 * @param {Record<string, number|null>} answers  question_id → chosen index in the shown order
 * @param {Map<string, object>} questionsById
 */
export function gradeAttempt(attemptQuestions, answers, questionsById, passMark = 80) {
  const results = attemptQuestions.map(({ question_id: id, options_order: order }) => {
    const q = questionsById.get(id);
    const shown = order.map((i) => q.options[i]);
    const correctIndex = shown.findIndex((o) => o === q.correct_option_text);
    const chosen = Number.isInteger(answers[id]) ? answers[id] : null;
    return {
      question_id: id,
      stem: q.stem,
      options: shown,
      chosen_index: chosen,
      correct_index: correctIndex,
      correct: chosen === correctIndex,
      explanation: q.explanation,
      concept_id: q.concept_id,
      lesson_id: q.lesson_id,
    };
  });
  const correct = results.filter((r) => r.correct).length;
  const score = Math.round((correct / results.length) * 1000) / 10;
  const wrong = results.filter((r) => !r.correct);
  return {
    results,
    correct,
    total: results.length,
    score,
    passed: score >= passMark,
    weakConcepts: [...new Set(wrong.map((r) => r.concept_id))],
    relearnLessons: [...new Set(wrong.map((r) => r.lesson_id).filter(Boolean))],
  };
}

async function moduleForQuiz(user, moduleId) {
  const module = await prisma.modules.findFirst({ where: { id: moduleId, status: 'published' } });
  if (!module) throw new AppError('Module not found.', 404);
  const view = await programView(user, module.program_id);
  const state = view.modules.find((m) => m.id === moduleId);
  if (!state?.unlocked) throw new AppError('Finish the earlier modules first to open this one.', 403);
  return { module, state, view };
}

/** Lessons the learner must go through again before retrying, and whether that is done. */
async function relearnStatus(userId, lastAttempt) {
  if (!lastAttempt || lastAttempt.passed !== false) return { required: [], pending: [] };
  const ids = Array.isArray(lastAttempt.relearn_lessons) ? lastAttempt.relearn_lessons : [];
  if (!ids.length) return { required: [], pending: [] };
  const [lessons, progress] = await Promise.all([
    prisma.lessons.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, sort_order: true } }),
    prisma.lesson_progress.findMany({ where: { user_id: userId, lesson_id: { in: ids } } }),
  ]);
  const reviewedAfter = new Set(progress.filter((p) => p.reviewed_at > lastAttempt.submitted_at).map((p) => p.lesson_id));
  const required = lessons.sort((a, b) => a.sort_order - b.sort_order).map((l) => ({ ...l, reviewed: reviewedAfter.has(l.id) }));
  return { required, pending: required.filter((l) => !l.reviewed) };
}

/** Quiz overview for a module page: attempts, best score, whether a new attempt can start. */
export async function quizOverview(user, moduleId) {
  const { module, state, view } = await moduleForQuiz(user, moduleId);
  const attempts = await prisma.quiz_attempts.findMany({
    where: { user_id: user.id, module_id: moduleId, submitted_at: { not: null } },
    orderBy: { submitted_at: 'desc' },
    select: { id: true, score: true, passed: true, submitted_at: true, weak_concepts: true, relearn_lessons: true },
  });
  const relearn = await relearnStatus(user.id, attempts[0]);
  const concepts = new Map((module.outline?.concepts || []).map((c) => [c.id, c.name]));
  const passMark = view.program.settings?.pass_mark ?? 80;
  let blockedReason = null;
  if (!state.hasQuiz) blockedReason = 'The quiz for this module is not ready yet.';
  else if (state.lessonsDone < state.lessonsTotal) blockedReason = 'Read every lesson of this module first.';
  else if (relearn.pending.length) blockedReason = 'Go through the lessons below again before your next try.';
  return {
    module: { id: module.id, title: module.title, sort_order: module.sort_order },
    program: { id: view.program.id, name: view.program.name },
    passMark,
    quizSize: QUIZ_SIZE,
    passed: state.quizPassed,
    canStart: !blockedReason,
    blockedReason,
    relearn: relearn.required,
    lastWeakConcepts: (attempts[0]?.passed === false ? attempts[0].weak_concepts || [] : []).map((id) => concepts.get(id) || id),
    attempts: attempts.map((a) => ({ id: a.id, score: Number(a.score), passed: a.passed, submitted_at: a.submitted_at })),
  };
}

/** Starts (or resumes) an attempt. Returns questions with shuffled options and no answers. */
export async function startAttempt(user, moduleId) {
  const overview = await quizOverview(user, moduleId);
  if (!overview.canStart) throw new AppError(overview.blockedReason, 409);

  const open = await prisma.quiz_attempts.findFirst({
    where: { user_id: user.id, module_id: moduleId, submitted_at: null, started_at: { gte: new Date(Date.now() - OPEN_ATTEMPT_MS) } },
    orderBy: { started_at: 'desc' },
  });
  let attempt = open;
  if (!attempt) {
    const pool = await prisma.questions.findMany({
      where: { module_id: moduleId, status: 'verified' },
      select: { id: true, concept_id: true, options: true, correct_option_text: true },
    });
    const previous = await prisma.quiz_attempts.findMany({ where: { user_id: user.id, module_id: moduleId }, select: { questions: true } });
    const seenIds = new Set(previous.flatMap((a) => a.questions.map((q) => q.question_id)));
    const picked = drawQuestions(pool, { seenIds });
    const questions = picked.map((q) => ({ question_id: q.id, options_order: shuffleOptions(q.options, q.correct_option_text).order }));
    attempt = await prisma.quiz_attempts.create({ data: { user_id: user.id, module_id: moduleId, questions } });
    await prisma.questions.updateMany({ where: { id: { in: picked.map((q) => q.id) } }, data: { times_served: { increment: 1 } } });
    const unseenLeft = pool.filter((q) => !seenIds.has(q.id) && !picked.some((p) => p.id === q.id)).length;
    if (unseenLeft < LOW_POOL) logger.info('Question pool running low for a learner', { moduleId, userId: user.id, unseenLeft });
  }

  const ids = attempt.questions.map((q) => q.question_id);
  const rows = await prisma.questions.findMany({ where: { id: { in: ids } }, select: { id: true, stem: true, type: true, options: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    attemptId: attempt.id,
    startedAt: attempt.started_at,
    questions: attempt.questions.map(({ question_id: id, options_order: order }) => ({
      id,
      type: byId.get(id).type,
      stem: byId.get(id).stem,
      options: order.map((i) => byId.get(id).options[i]),
    })),
  };
}

/** Grades and stores an attempt. Unanswered questions count as wrong. */
export async function submitAttempt(user, attemptId, answers) {
  const attempt = await prisma.quiz_attempts.findFirst({ where: { id: attemptId, user_id: user.id } });
  if (!attempt) throw new AppError('Attempt not found.', 404);
  if (attempt.submitted_at) throw new AppError('This attempt was already submitted.', 409);
  const { view } = await moduleForQuiz(user, attempt.module_id);

  const ids = attempt.questions.map((q) => q.question_id);
  const questions = await prisma.questions.findMany({ where: { id: { in: ids } } });
  const passMark = view.program.settings?.pass_mark ?? 80;
  const graded = gradeAttempt(attempt.questions, answers || {}, new Map(questions.map((q) => [q.id, q])), passMark);

  await prisma.quiz_attempts.update({
    where: { id: attempt.id },
    data: {
      answers,
      score: graded.score,
      passed: graded.passed,
      weak_concepts: graded.weakConcepts,
      relearn_lessons: graded.passed ? [] : graded.relearnLessons,
      submitted_at: new Date(),
    },
  });

  const module = await prisma.modules.findUnique({ where: { id: attempt.module_id }, include: { lessons: { select: { id: true, title: true } } } });
  const conceptNames = new Map((module.outline?.concepts || []).map((c) => [c.id, c.name]));
  const lessonTitles = new Map(module.lessons.map((l) => [l.id, l.title]));
  return {
    score: graded.score,
    correct: graded.correct,
    total: graded.total,
    passed: graded.passed,
    passMark,
    weakConcepts: graded.weakConcepts.map((id) => conceptNames.get(id) || id),
    relearnLessons: graded.passed ? [] : graded.relearnLessons.map((id) => ({ id, title: lessonTitles.get(id) || 'Lesson' })),
    results: graded.results.map(({ lesson_id: lessonId, ...r }) => ({ ...r, concept: conceptNames.get(r.concept_id) || r.concept_id, lesson: lessonId ? { id: lessonId, title: lessonTitles.get(lessonId) } : null })),
  };
}
