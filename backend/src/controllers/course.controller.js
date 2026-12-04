/**
 * Admin → Course (doc 09 steps 2.1–2.4): generate the outline, approve it, write
 * lessons, edit, regenerate one lesson, approve lessons, publish modules.
 * AI work runs in the worker (queue "generate"); the screen polls the job.
 */
import prisma from '../config/database.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';
import { QUEUES } from '../queues/index.js';
import { enqueue, jobStatus } from '../queues/enqueue.js';
import { sha256 } from '../utils/hash.js';
import * as pool from '../services/quiz/questionPool.service.js';
import * as revisions from '../services/course/lessonRevision.service.js';
import * as academy from '../services/course/academy.service.js';
import { approveLesson as approveLessonService, approveOutline as approveOutlineService, publishModule as publishModuleService } from '../services/course/courseState.service.js';

const GENERATE_JOB = { attempts: 1 }; // the gateway already retries provider errors

async function programInOrg(programId, orgId) {
  const program = await prisma.programs.findFirst({ where: { id: programId, organization_id: orgId } });
  if (!program) throw new AppError('Program not found.', 404);
  return program;
}
async function moduleInOrg(moduleId, orgId) {
  const module = await prisma.modules.findFirst({ where: { id: moduleId, organization_id: orgId } });
  if (!module) throw new AppError('Module not found.', 404);
  return module;
}
async function lessonInOrg(lessonId, orgId) {
  const lesson = await prisma.lessons.findFirst({ where: { id: lessonId, module: { organization_id: orgId } }, include: { module: true } });
  if (!lesson) throw new AppError('Lesson not found.', 404);
  return lesson;
}

/** The product's sales program with every module and lesson. */
export const getCourse = catchAsync(async (req, res) => {
  const program = await prisma.programs.findFirst({
    where: { product_id: req.params.productId, organization_id: req.user.organization_id, type: 'sales' },
    include: {
      modules: {
        orderBy: { sort_order: 'asc' },
        include: {
          lessons: {
            orderBy: { sort_order: 'asc' },
            include: { revisions: { where: { status: 'draft' }, orderBy: { created_at: 'desc' }, take: 1 } },
          },
          _count: { select: { module_chunks: true } },
        },
      },
    },
  });
  if (!program) throw new AppError('This product has no sales program.', 404);
  res.json({ success: true, program });
});

export const generateOutline = catchAsync(async (req, res) => {
  const program = await programInOrg(req.params.programId, req.user.organization_id);
  const advanced = await prisma.modules.count({ where: { program_id: program.id, status: { not: 'draft' } } });
  if (advanced) throw new AppError('Some modules are already approved, so the outline cannot be regenerated.', 409);
  const jobId = await enqueue(QUEUES.GENERATE, 'course-outline', { programId: program.id, userId: req.user.id }, GENERATE_JOB);
  res.status(202).json({ success: true, jobId });
});

export const approveOutline = catchAsync(async (req, res) => {
  const program = await programInOrg(req.params.programId, req.user.organization_id);
  const result = await approveOutlineService({ programId: program.id, userId: req.user.id });
  res.json({ success: true, ...result });
});

/** Edits a module's title and outline text. Not allowed once published. */
export const updateModule = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  if (module.status === 'published') throw new AppError('A published module cannot be edited.', 409);
  const { title, summary, objectives, concepts } = req.body;
  const outline = { ...(module.outline || {}) };
  if (summary !== undefined) outline.summary = summary;
  if (objectives !== undefined) outline.objectives = objectives;
  if (concepts !== undefined) {
    // Keep existing concept IDs; new concepts get the next free number
    const prefix = `M${String(module.sort_order).padStart(2, '0')}-C`;
    let next = Math.max(0, ...(outline.concepts || []).map((c) => Number(c.id?.split('-C')[1]) || 0)) + 1;
    outline.concepts = concepts.map((c) => ({ id: c.id || `${prefix}${next++}`, name: c.name, description: c.description }));
  }
  const updated = await prisma.modules.update({
    where: { id: module.id },
    data: { ...(title !== undefined ? { title } : {}), outline },
  });
  res.json({ success: true, module: updated });
});

export const deleteModule = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  if (module.status !== 'draft') throw new AppError('Only modules of a draft outline can be deleted.', 409);
  await prisma.modules.delete({ where: { id: module.id } });
  res.json({ success: true });
});

export const writeModuleLessons = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  if (module.status !== 'outline_approved') throw new AppError('Approve the outline first. Lessons of a published module cannot be rewritten.', 409);
  const jobId = await enqueue(QUEUES.GENERATE, 'module-lessons', { moduleId: module.id, userId: req.user.id }, GENERATE_JOB);
  res.status(202).json({ success: true, jobId });
});

/** Regenerates one lesson, optionally with a reviewer note ("shorter", "add the Linux facts"). */
export const regenerateLesson = catchAsync(async (req, res) => {
  const lesson = await lessonInOrg(req.params.id, req.user.organization_id);
  if (lesson.module.status !== 'outline_approved') throw new AppError('Lessons can be written only while the module outline is approved and not yet published.', 409);
  const jobId = await enqueue(
    QUEUES.GENERATE,
    'lesson',
    { lessonId: lesson.id, note: req.body.note || '', force: true, userId: req.user.id },
    GENERATE_JOB,
  );
  res.status(202).json({ success: true, jobId });
});

/**
 * Edits a lesson. Content edits send it back to draft for a fresh approval.
 * The plan (title, focus, pages) can change only before the lesson is approved.
 */
export const updateLesson = catchAsync(async (req, res) => {
  const lesson = await lessonInOrg(req.params.id, req.user.organization_id);
  if (lesson.module.status === 'published') throw new AppError('This module is published: use "Revise" to change the lesson. Learners keep the live text until the revision is approved.', 409);
  const { title, focus, source_urls, content_md, key_points } = req.body;
  const data = {};
  if (title !== undefined) data.title = title;
  if (focus !== undefined) data.focus = focus;
  if (source_urls !== undefined) data.plan = { ...(lesson.plan || {}), source_urls };
  if (content_md !== undefined) {
    data.content_md = content_md;
    data.content_hash = sha256(content_md);
  }
  if (key_points !== undefined) data.key_points = key_points;
  // Any edit to written content, or to an approved lesson, needs a fresh approval.
  // Editing the plan of an unwritten lesson keeps it "planned".
  if (content_md !== undefined || lesson.status === 'approved') {
    Object.assign(data, { status: 'draft', approved_by: null, approved_at: null });
  }
  const updated = await prisma.lessons.update({ where: { id: lesson.id }, data });
  res.json({ success: true, lesson: updated });
});

export const approveLesson = catchAsync(async (req, res) => {
  const lesson = await lessonInOrg(req.params.id, req.user.organization_id);
  const updated = await approveLessonService({ lessonId: lesson.id, userId: req.user.id });
  res.json({ success: true, lesson: updated });
});

export const publishModule = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  const result = await publishModuleService({ moduleId: module.id, userId: req.user.id });
  res.json({ success: true, ...result });
});

// ── Lesson revisions (lessons of published modules) ───────────────────

async function revisionInOrg(id, orgId) {
  const r = await prisma.lesson_revisions.findFirst({ where: { id, lesson: { module: { organization_id: orgId } } } });
  if (!r) throw new AppError('Revision not found.', 404);
  return r;
}

/** Starts a draft revision; origin "ai" also queues a rewrite from the current website text. */
export const startRevision = catchAsync(async (req, res) => {
  const lesson = await lessonInOrg(req.params.id, req.user.organization_id);
  const { origin, note, contentUpdateId } = req.body;
  if (contentUpdateId) {
    const update = await prisma.content_updates.findFirst({ where: { id: contentUpdateId, product: { organization_id: req.user.organization_id } } });
    if (!update) throw new AppError('Website update not found.', 404);
  }
  const { revision, created } = await revisions.startRevision({ lessonId: lesson.id, userId: req.user.id, origin, note, contentUpdateId });
  let jobId = null;
  if (origin === 'ai') {
    try {
      jobId = await enqueue(QUEUES.GENERATE, 'lesson-revision', { revisionId: revision.id, userId: req.user.id }, GENERATE_JOB);
    } catch (err) {
      // The draft copy stays usable for a hand edit
      await revisions.markRewriteFailed(revision.id, err.message);
      throw err;
    }
  }
  res.status(created ? 201 : 200).json({ success: true, revision, jobId });
});

export const editRevision = catchAsync(async (req, res) => {
  const r = await revisionInOrg(req.params.id, req.user.organization_id);
  const revision = await revisions.editRevision({ revisionId: r.id, contentMd: req.body.content_md, keyPoints: req.body.key_points });
  res.json({ success: true, revision });
});

export const approveRevision = catchAsync(async (req, res) => {
  const r = await revisionInOrg(req.params.id, req.user.organization_id);
  res.json({ success: true, ...(await revisions.approveRevision({ revisionId: r.id, userId: req.user.id })) });
});

export const rejectRevision = catchAsync(async (req, res) => {
  const r = await revisionInOrg(req.params.id, req.user.organization_id);
  res.json({ success: true, revision: await revisions.rejectRevision({ revisionId: r.id, userId: req.user.id }) });
});

/** Tier 1 re-check of a revised lesson's questions (one call, about $0.001); runs inline. */
export const recheckLessonQuestions = catchAsync(async (req, res) => {
  const lesson = await lessonInOrg(req.params.id, req.user.organization_id);
  const result = await revisions.recheckLessonQuestions({ lessonId: lesson.id, userId: req.user.id });
  res.json({ success: true, checked: result.checked, flagged: result.flagged });
});

// ── Question pool (doc 09 steps 4.1–4.2) ─────────────────────────────

export const listQuestions = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  const status = req.validated?.status;
  const questions = await prisma.questions.findMany({
    where: { module_id: module.id, ...(status ? { status } : {}) },
    orderBy: [{ status: 'asc' }, { concept_id: 'asc' }, { created_at: 'asc' }],
  });
  res.json({ success: true, counts: await pool.poolCounts(module.id), questions });
});

export const buildQuestions = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  if (module.status !== 'published') throw new AppError('Publish the module before writing its quiz questions.', 409);
  const jobId = await enqueue(QUEUES.GENERATE, 'question-pool', { moduleId: module.id, userId: req.user.id }, GENERATE_JOB);
  res.status(202).json({ success: true, jobId });
});

export const approveQuestions = catchAsync(async (req, res) => {
  const module = await moduleInOrg(req.params.id, req.user.organization_id);
  res.json({ success: true, ...(await pool.approvePool({ moduleId: module.id, userId: req.user.id })) });
});

async function questionInOrg(id, orgId) {
  const q = await prisma.questions.findFirst({ where: { id, module: { organization_id: orgId } }, include: { module: true } });
  if (!q) throw new AppError('Question not found.', 404);
  return q;
}

/** A reviewer's edit is a human check: the question becomes "checked" and can then be approved. */
export const updateQuestion = catchAsync(async (req, res) => {
  const q = await questionInOrg(req.params.id, req.user.organization_id);
  if (q.status === 'retired') throw new AppError('A retired question cannot be edited.', 409);
  const next = { ...q, ...req.body };
  const { kept, dropped } = pool.validateQuestions([next], {
    conceptIds: (q.module.outline?.concepts || []).map((c) => c.id),
    allowedTags: q.segment_tags,
  });
  if (!kept.length) throw new AppError(`Please fix the question: ${dropped[0].reason}.`, 400);
  const updated = await prisma.questions.update({
    where: { id: q.id },
    data: { ...kept[0], segment_tags: q.segment_tags, status: 'checked', check_notes: null, approved_by: null, approved_at: null },
  });
  res.json({ success: true, question: updated });
});

/** Approve one checked question (verified) or retire any question. */
export const setQuestionStatus = catchAsync(async (req, res) => {
  const q = await questionInOrg(req.params.id, req.user.organization_id);
  const { status } = req.body;
  if (status === 'verified' && q.status !== 'checked') throw new AppError('Only a checked question can be approved. Edit a flagged one first.', 409);
  if (status === 'verified' && q.module.status !== 'published') throw new AppError('Publish the module first.', 409);
  const updated = await prisma.questions.update({
    where: { id: q.id },
    data: status === 'verified' ? { status, approved_by: req.user.id, approved_at: new Date() } : { status },
  });
  res.json({ success: true, question: updated });
});

// ── Build academy (G3a) ───────────────────────────────────────────────

/** What Build academy would do now, what waits for a person, the last run and today's budget. */
export const getAcademy = catchAsync(async (req, res) => {
  const program = await programInOrg(req.params.programId, req.user.organization_id);
  res.json({ success: true, ...(await academy.academyStatus(program)) });
});

export const startAcademy = catchAsync(async (req, res) => {
  const program = await programInOrg(req.params.programId, req.user.organization_id);
  res.status(202).json({ success: true, ...(await academy.startAcademy({ program, user: req.user })) });
});

export const stopAcademy = catchAsync(async (req, res) => {
  const program = await programInOrg(req.params.programId, req.user.organization_id);
  res.json({ success: true, ...(await academy.stopAcademy({ program })) });
});

export const getJob = catchAsync(async (req, res) => {
  res.json({ success: true, job: await jobStatus(QUEUES.GENERATE, req.params.jobId) });
});
