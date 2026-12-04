/**
 * Lesson revisions: changing a lesson of a published module (doc 13 section 6.3,
 * for lessons the daily sync flags). The live lesson stays as it is for learners
 * until a SuperAdmin approves the revision, so nothing unapproved reaches them.
 *
 *  - startRevision: a draft copy of the live lesson (one draft per lesson);
 *    origin "ai" also asks the worker to rewrite it from the current website text
 *  - rewriteRevisionWithAI: one Tier 3 call (lesson_write), stored in the revision
 *  - editRevision / rejectRevision
 *  - approveRevision: the revision becomes the live lesson; the old text is kept in
 *    the revision; the lesson's live and checked questions go back to "unverified"
 *    (out of the quiz pool) until they are re-checked and approved again
 *  - recheckLessonQuestions: Tier 1 check of those questions against the new text
 */
import prisma from '../../config/database.js';
import AppError from '../../utils/AppError.js';
import { sha256 } from '../../utils/hash.js';
import { mentionsDiscount, mentionsDiscountAmount } from '../../utils/contentGuards.js';
import { composeLesson, loadLessonForWriting } from './lesson.service.js';
import { verifyLessonQuestions } from '../quiz/questionPool.service.js';

/** A rewrite that has not finished in this time is treated as lost (worker restart). */
export const STALE_AI_MS = 15 * 60_000;
const MIN_WORDS = 250;

/** Statuses of questions that go back for a re-check when their lesson changes. */
export const RECHECK_FROM = Object.freeze(['verified', 'checked']);

/** Problems a reviewer must see before approving a revision. */
export function revisionWarnings(contentMd, keyPoints = []) {
  const warnings = [];
  const text = `${contentMd}\n${keyPoints.join('\n')}`;
  if (mentionsDiscountAmount(text)) warnings.push('States a discount amount: remove it before approving (approval is blocked until then).');
  else if (mentionsDiscount(text)) warnings.push('Mentions discounts: check it only says that none are offered.');
  const words = String(contentMd).split(/\s+/).filter(Boolean).length;
  if (words < MIN_WORDS) warnings.push(`Short lesson (${words} words).`);
  return warnings;
}

/** Whether an AI rewrite is still running (and not stale). */
export function rewriteRunning(revision, now = Date.now()) {
  return revision.ai_status === 'running' && now - new Date(revision.updated_at).getTime() < STALE_AI_MS;
}

/** Why a revision cannot be approved, or null. Pure, so it is unit-tested. */
export function approvalBlocker(revision, lesson) {
  if (revision.status !== 'draft') return `This revision is already ${revision.status}.`;
  if (rewriteRunning(revision)) return 'The AI rewrite is still running. Wait for it to finish.';
  if (!String(revision.content_md).trim()) return 'The revision has no text.';
  if (mentionsDiscountAmount(`${revision.content_md}\n${(revision.key_points || []).join('\n')}`)) {
    return 'The revision states a discount amount. Remove it before approving: only the public price list may be taught.';
  }
  if (revision.content_md.trim() === String(lesson.content_md).trim()
    && JSON.stringify(revision.key_points || []) === JSON.stringify(lesson.key_points || [])) {
    return 'The revision is the same as the live lesson. Edit it, or reject it.';
  }
  return null;
}

async function loadRevision(revisionId) {
  const revision = await prisma.lesson_revisions.findUnique({
    where: { id: revisionId },
    include: { lesson: { include: { module: true } } },
  });
  if (!revision) throw new AppError('Revision not found.', 404);
  return revision;
}

/**
 * Starts (or returns) the lesson's draft revision. With origin "ai" the revision
 * is marked as being rewritten; the caller queues rewriteRevisionWithAI.
 * @returns {Promise<{ revision: object, created: boolean }>}
 */
export async function startRevision({ lessonId, userId = null, origin = 'copy', note = '', contentUpdateId = null }) {
  const lesson = await prisma.lessons.findUniqueOrThrow({ where: { id: lessonId }, include: { module: true } });
  if (lesson.module.status !== 'published') throw new AppError('Only lessons of a published module are revised. Edit this lesson directly.', 409);
  if (lesson.status !== 'approved') throw new AppError('Only an approved lesson can be revised.', 409);
  const cleanNote = String(note || '').trim() || null;

  const open = await prisma.lesson_revisions.findFirst({ where: { lesson_id: lessonId, status: 'draft' }, orderBy: { created_at: 'desc' } });
  if (open) {
    if (origin !== 'ai') return { revision: open, created: false };
    if (rewriteRunning(open)) throw new AppError('This lesson is already being rewritten.', 409);
    const revision = await prisma.lesson_revisions.update({
      where: { id: open.id },
      data: { origin: 'ai', ai_status: 'running', error: null, ...(cleanNote ? { note: cleanNote } : {}), ...(contentUpdateId ? { content_update_id: contentUpdateId } : {}) },
    });
    return { revision, created: false };
  }

  const revision = await prisma.lesson_revisions.create({
    data: {
      lesson_id: lessonId,
      content_md: lesson.content_md,
      key_points: lesson.key_points,
      source_refs: lesson.source_refs,
      note: cleanNote,
      content_update_id: contentUpdateId,
      origin,
      ai_status: origin === 'ai' ? 'running' : 'none',
      prompt_version: lesson.prompt_version,
      model: lesson.model,
      warnings: [],
      created_by: userId,
    },
  });
  return { revision, created: true };
}

/** Worker job: rewrites the revision from the lesson's pages as they are now. */
export async function rewriteRevisionWithAI({ revisionId, userId = null }) {
  const revision = await prisma.lesson_revisions.findUniqueOrThrow({ where: { id: revisionId } });
  if (revision.status !== 'draft') return { skipped: true };
  try {
    const lesson = await loadLessonForWriting(revision.lesson_id);
    const note = [
      'This is a revision of a published lesson. The source pages may have changed since it was written: teach what they say now.',
      revision.note,
    ].filter(Boolean).join('\n');
    const { data, model, promptVersion, sourceUrls, warnings, costUsd } = await composeLesson({ lesson, note, regenerate: true, userId });
    await prisma.lesson_revisions.update({
      where: { id: revisionId },
      data: {
        content_md: data.content_md.trim(),
        key_points: data.key_points,
        source_refs: sourceUrls.map((url) => ({ url })),
        prompt_version: promptVersion,
        model,
        warnings,
        ai_status: 'none',
        error: null,
      },
    });
    return { costUsd, warnings };
  } catch (err) {
    await prisma.lesson_revisions.update({ where: { id: revisionId }, data: { ai_status: 'failed', error: err.message.slice(0, 500) } });
    throw err;
  }
}

/** Marks an AI rewrite that could not be queued as failed, so the draft stays usable. */
export async function markRewriteFailed(revisionId, message) {
  await prisma.lesson_revisions.update({ where: { id: revisionId }, data: { ai_status: 'failed', error: String(message).slice(0, 500) } });
}

export async function editRevision({ revisionId, contentMd, keyPoints }) {
  const revision = await loadRevision(revisionId);
  if (revision.status !== 'draft') throw new AppError(`This revision is already ${revision.status}.`, 409);
  if (rewriteRunning(revision)) throw new AppError('The AI rewrite is still running. Wait for it to finish.', 409);
  const content = contentMd !== undefined ? contentMd : revision.content_md;
  const points = keyPoints !== undefined ? keyPoints : revision.key_points;
  return prisma.lesson_revisions.update({
    where: { id: revisionId },
    data: { content_md: content, key_points: points, warnings: revisionWarnings(content, points), ...(revision.ai_status === 'failed' ? { ai_status: 'none' } : {}) },
  });
}

export async function rejectRevision({ revisionId, userId }) {
  const revision = await loadRevision(revisionId);
  if (revision.status !== 'draft') throw new AppError(`This revision is already ${revision.status}.`, 409);
  if (rewriteRunning(revision)) throw new AppError('The AI rewrite is still running. Wait for it to finish.', 409);
  return prisma.lesson_revisions.update({ where: { id: revisionId }, data: { status: 'rejected', reviewed_by: userId, reviewed_at: new Date() } });
}

/**
 * Puts an approved revision live. Returns how many of the lesson's questions
 * left the quiz pool for a re-check.
 */
export async function approveRevision({ revisionId, userId }) {
  const revision = await loadRevision(revisionId);
  const { lesson } = revision;
  const blocker = approvalBlocker(revision, lesson);
  if (blocker) throw new AppError(blocker, 409);

  const now = new Date();
  const note = `The lesson was revised on ${now.toISOString().slice(0, 10)}. Re-check this question against the new text.`;
  const [, , requeued] = await prisma.$transaction([
    prisma.lesson_revisions.update({
      where: { id: revision.id },
      data: {
        status: 'approved',
        reviewed_by: userId,
        reviewed_at: now,
        previous: {
          content_md: lesson.content_md,
          key_points: lesson.key_points,
          source_refs: lesson.source_refs,
          content_hash: lesson.content_hash,
          prompt_version: lesson.prompt_version,
          model: lesson.model,
          approved_by: lesson.approved_by,
          approved_at: lesson.approved_at,
        },
      },
    }),
    prisma.lessons.update({
      where: { id: lesson.id },
      data: {
        content_md: revision.content_md.trim(),
        key_points: revision.key_points,
        source_refs: revision.source_refs,
        content_hash: sha256(revision.content_md),
        prompt_version: revision.prompt_version,
        model: revision.model,
        approved_by: userId,
        approved_at: now,
      },
    }),
    prisma.questions.updateMany({
      where: { lesson_id: lesson.id, status: { in: RECHECK_FROM } },
      data: { status: 'unverified', check_notes: note, approved_by: null, approved_at: null },
    }),
  ]);
  const pool = await prisma.questions.count({ where: { module_id: lesson.module_id, status: 'verified' } });
  return { questionsToRecheck: requeued.count, moduleQuestionsLive: pool };
}

/** Tier 1 re-check of the lesson's unverified questions against its live text. */
export async function recheckLessonQuestions({ lessonId, userId = null }) {
  const lesson = await prisma.lessons.findUniqueOrThrow({ where: { id: lessonId }, include: { module: true } });
  if (lesson.module.status !== 'published' || lesson.status !== 'approved') throw new AppError('Only questions of a published, approved lesson are re-checked.', 409);
  const waiting = await prisma.questions.count({ where: { lesson_id: lessonId, status: 'unverified' } });
  if (!waiting) throw new AppError('This lesson has no questions waiting for a check.', 409);
  return verifyLessonQuestions({ lessonId, userId });
}
