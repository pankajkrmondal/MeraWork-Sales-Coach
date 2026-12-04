/**
 * Learner portal (doc 09 phase 3): courses, module tree with locks, lessons,
 * completion, and the streamed Learning Assistant. Every route here runs after
 * authenticate + requireActive, so pending sign-ups cannot use it.
 */
import catchAsync from '../utils/catchAsync.js';
import logger from '../config/logger.js';
import config from '../config/index.js';
import * as progress from '../services/learner/progress.service.js';
import { answersToday, askAssistant, rateAnswer } from '../services/assistant/assistant.service.js';
import * as quiz from '../services/quiz/quiz.service.js';
import { rateTurn } from '../services/roleplay/roleplay.service.js';

export const listPrograms = catchAsync(async (req, res) => {
  const programs = await progress.learnerPrograms(req.user);
  const views = await Promise.all(programs.map((p) => progress.programView(req.user, p.id)));
  res.json({
    success: true,
    programs: views.map((v) => ({ ...v.program, totals: v.totals })),
  });
});

export const getProgram = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await progress.programView(req.user, req.params.programId)) });
});

export const getLesson = catchAsync(async (req, res) => {
  const { lesson, module, view } = await progress.openLesson(req.user, req.params.lessonId);
  const ordered = view.modules.flatMap((m) => m.lessons.map((l) => ({ ...l, module_id: m.id, unlocked: m.unlocked })));
  const i = ordered.findIndex((l) => l.id === lesson.id);
  res.json({
    success: true,
    lesson: {
      id: lesson.id,
      title: lesson.title,
      sort_order: lesson.sort_order,
      content_md: lesson.content_md,
      key_points: lesson.key_points,
      source_refs: lesson.source_refs,
      completed: ordered[i]?.completed || false,
    },
    module: {
      id: module.id,
      title: module.title,
      sort_order: module.sort_order,
      lessonsDone: module.lessonsDone,
      lessonsTotal: module.lessonsTotal,
      hasQuiz: module.hasQuiz,
      quizPassed: module.quizPassed,
    },
    program: view.program,
    prev: i > 0 ? { id: ordered[i - 1].id, title: ordered[i - 1].title } : null,
    next: i >= 0 && i < ordered.length - 1 && ordered[i + 1].unlocked ? { id: ordered[i + 1].id, title: ordered[i + 1].title } : null,
  });
});

export const completeLesson = catchAsync(async (req, res) => {
  const view = await progress.completeLesson(req.user, req.params.lessonId);
  res.json({ success: true, totals: view.totals });
});

export const assistantStatus = catchAsync(async (req, res) => {
  const used = await answersToday(req.user.id);
  res.json({ success: true, used, limit: config.limits.assistantQuestionsPerDay });
});

/**
 * Streams an answer as server-sent events:
 *   meta  { threadId, sources }   before the answer
 *   delta { text }                 pieces of the answer
 *   done  { messageId, cached }    after it is saved
 *   error { message }              on failure (nothing saved, nothing counted)
 */
export const ask = async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx: do not buffer
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on('close', () => abort.abort());

  try {
    const { programId, moduleId, threadId, question } = req.body;
    const result = await askAssistant({
      user: req.user,
      programId,
      moduleId: moduleId || null,
      threadId: threadId || null,
      question,
      signal: abort.signal,
      onMeta: (meta) => send('meta', meta),
      onDelta: (text) => send('delta', { text }),
    });
    send('done', { messageId: result.messageId, cached: result.cached });
  } catch (err) {
    if (!abort.signal.aborted) {
      const known = err.isOperational || err.statusCode;
      if (!known) logger.error('Assistant failed', { error: err.message, stack: err.stack });
      send('error', { message: known ? err.message : 'The assistant could not answer just now. Please try again.' });
    }
  } finally {
    res.end();
  }
};

// ── Module quiz (doc 09 step 4.3) ────────────────────────────────────

export const quizOverview = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await quiz.quizOverview(req.user, req.params.moduleId)) });
});

export const startQuiz = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await quiz.startAttempt(req.user, req.params.moduleId)) });
});

export const submitQuiz = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await quiz.submitAttempt(req.user, req.params.attemptId, req.body.answers)) });
});

export const feedback = catchAsync(async (req, res) => {
  const { target_type, target_id, rating } = req.body;
  const comment = req.body.comment || null;
  if (target_type === 'roleplay_turn') await rateTurn({ user: req.user, turnId: target_id, rating, comment });
  else await rateAnswer({ user: req.user, messageId: target_id, rating, comment });
  res.json({ success: true });
});
