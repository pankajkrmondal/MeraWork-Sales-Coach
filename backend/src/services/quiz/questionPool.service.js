/**
 * Question pool (Road-Map doc 09 steps 4.1–4.2).
 *  1. Tier 3 writes 8–10 questions per approved lesson (about 40 per module),
 *     grounded only in that lesson, so a wrong answer can point to its lesson.
 *  2. Code checks structure (four options, one exact correct answer, known
 *     concept, no "all of the above", no discount amount).
 *  3. Tier 1 checks each answer against the lesson: checked or flagged.
 *  4. Near-duplicates within a module are flagged using embeddings.
 *  5. A SuperAdmin approves the module's pool: checked → verified (live).
 */
import prisma from '../../config/database.js';
import logger from '../../config/logger.js';
import { callAI } from '../../ai/gateway.js';
import { embedTexts } from '../../ai/embeddings.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { questionVerifySchema, questionWriteSchema } from '../../ai/schemas/questions.js';
import AppError from '../../utils/AppError.js';
import { sha256 } from '../../utils/hash.js';
import { mentionsDiscountAmount } from '../../utils/contentGuards.js';
import { loadProductData } from '../products/productData.js';
import { segmentTag } from '../segments/segmentRegistry.js';

export const TARGET_PER_MODULE = 40;
const DUPLICATE_SIMILARITY = 0.92;
const BANNED_OPTIONS = /^(all|none|both|neither) of (the )?(above|these)\.?$/i;
const EDITABLE = ['unverified', 'checked', 'flagged']; // regeneration replaces these; verified and retired stay

export const questionsPerLesson = (lessonCount, target = TARGET_PER_MODULE) => Math.max(6, Math.ceil(target / Math.max(1, lessonCount)));

const questionHash = (q) => sha256(`${q.stem.trim().toLowerCase()}\n${q.correct_option_text.trim().toLowerCase()}`);

/**
 * Structural checks on generated questions.
 * @returns {{ kept: object[], dropped: { stem: string, reason: string }[] }}
 */
export function validateQuestions(questions, { conceptIds, allowedTags }) {
  const concepts = new Set(conceptIds);
  const tags = new Set(allowedTags);
  const kept = [];
  const dropped = [];
  const seen = new Set();
  for (const q of questions) {
    const options = q.options.map((o) => String(o).trim()).filter(Boolean);
    const correct = q.correct_option_text.trim();
    const drop = (reason) => dropped.push({ stem: q.stem, reason });
    if (q.stem.trim().length < 15) { drop('stem too short'); continue; }
    if (q.type === 'true_false') {
      if (options.length !== 2 || !options.every((o) => /^(true|false)$/i.test(o))) { drop('true/false needs exactly True and False'); continue; }
    } else if (options.length !== 4) { drop(`needs 4 options, has ${options.length}`); continue; }
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) { drop('duplicate options'); continue; }
    if (options.filter((o) => o === correct).length !== 1) { drop('correct answer is not exactly one of the options'); continue; }
    if (options.some((o) => BANNED_OPTIONS.test(o))) { drop('uses "all/none of the above"'); continue; }
    if (!concepts.has(q.concept_id)) { drop(`unknown concept ${q.concept_id}`); continue; }
    if (mentionsDiscountAmount(`${q.stem}\n${options.join('\n')}\n${q.explanation}`)) { drop('mentions a discount amount'); continue; }
    const clean = {
      concept_id: q.concept_id,
      type: q.type,
      difficulty: q.difficulty,
      stem: q.stem.trim(),
      options,
      correct_option_text: correct,
      explanation: q.explanation.trim(),
      segment_tags: [...new Set(q.segment_tags.filter((t) => tags.has(t)))],
    };
    const hash = questionHash(clean);
    if (seen.has(hash)) { drop('repeated question'); continue; }
    seen.add(hash);
    kept.push({ ...clean, content_hash: hash });
  }
  return { kept, dropped };
}

async function lessonContext(lessonId) {
  const lesson = await prisma.lessons.findUniqueOrThrow({
    where: { id: lessonId },
    include: { module: { include: { program: { include: { product: true } }, lessons: { select: { id: true } } } } },
  });
  if (lesson.status !== 'approved') throw new AppError('Questions are written only from approved lessons.', 409);
  return lesson;
}

/** Writes this lesson's questions (replacing its unapproved ones). */
export async function writeLessonQuestions({ lessonId, count = null, userId = null, regenerate = false }) {
  const lesson = await lessonContext(lessonId);
  const { module } = lesson;
  const { program } = module;
  const n = count || questionsPerLesson(module.lessons.length);
  const facts = loadProductData(program.product.slug, 'product', {});
  const segments = await prisma.product_segments.findMany({ where: { product_id: program.product_id }, select: { dimension: true, name: true } });
  const allowedTags = segments.map((s) => segmentTag(s.dimension, s.name));
  const concepts = module.outline?.concepts || [];

  const prompt = loadPrompt('question_write', 1);
  const system = renderPrompt(prompt.text, {
    program_name: program.name,
    product_name: program.product.name,
    module_number: module.sort_order,
    module_title: module.title,
    module_concepts: concepts.map((c) => `- ${c.id} ${c.name}: ${c.description}`).join('\n'),
    question_count: n,
    scenario_share: Math.ceil(n * 0.4),
    pricing_rule: facts.pricing_rule || 'the prices stated in the lesson.',
    segment_tags: allowedTags.join(', '),
  });
  const content = `<lesson title="${lesson.title}">\n${lesson.content_md}\n\nKey points:\n${(lesson.key_points || []).map((k) => `- ${k}`).join('\n')}\n</lesson>`;

  const { data, model, costUsd, cached } = await callAI({
    route: 'question_pool',
    system,
    messages: [{ role: 'user', content }],
    schema: questionWriteSchema,
    schemaName: 'questions',
    promptVersion: prompt.version,
    userId,
    cacheKeyParts: regenerate ? { regeneration: Date.now() } : {},
  });

  const { kept, dropped } = validateQuestions(data.questions, { conceptIds: concepts.map((c) => c.id), allowedTags });
  for (const d of dropped) logger.warn('Question dropped', { lessonId, reason: d.reason, stem: d.stem.slice(0, 120) });

  await prisma.$transaction(async (tx) => {
    await tx.questions.deleteMany({ where: { lesson_id: lessonId, status: { in: EDITABLE } } });
    await tx.questions.createMany({
      data: kept.map((q) => ({
        module_id: module.id,
        lesson_id: lessonId,
        ...q,
        status: 'unverified',
        prompt_version: prompt.version,
        model,
      })),
    });
  }, { timeout: 60_000, maxWait: 10_000 });
  return { written: kept.length, dropped, costUsd, cached };
}

/** Tier 1 check of this lesson's unverified questions against the lesson text. */
export async function verifyLessonQuestions({ lessonId, userId = null }) {
  const lesson = await lessonContext(lessonId);
  const questions = await prisma.questions.findMany({ where: { lesson_id: lessonId, status: 'unverified' }, orderBy: { created_at: 'asc' } });
  if (!questions.length) return { checked: 0, flagged: 0, costUsd: 0 };

  const prompt = loadPrompt('question_verify', 1);
  const list = questions
    .map((q, i) => `${i + 1}. ${q.stem}\n${q.options.map((o, k) => `   ${String.fromCharCode(65 + k)}) ${o}`).join('\n')}\n   Keyed answer: ${q.correct_option_text}`)
    .join('\n\n');
  const { data, costUsd } = await callAI({
    route: 'question_verify',
    system: prompt.text,
    messages: [{ role: 'user', content: `<lesson>\n${lesson.content_md}\n</lesson>\n\n<questions>\n${list}\n</questions>` }],
    schema: questionVerifySchema,
    schemaName: 'question_verdicts',
    promptVersion: prompt.version,
    userId,
  });

  const byIndex = new Map(data.verdicts.map((v) => [v.index, v]));
  let checked = 0;
  let flagged = 0;
  for (const [i, q] of questions.entries()) {
    const v = byIndex.get(i + 1);
    const ok = v && v.answer_supported && v.single_correct;
    await prisma.questions.update({
      where: { id: q.id },
      data: ok
        ? { status: 'checked', check_notes: null }
        : { status: 'flagged', check_notes: v ? v.issue || 'Failed the answer check.' : 'The checker returned no verdict.' },
    });
    if (ok) checked += 1;
    else flagged += 1;
  }
  return { checked, flagged, costUsd };
}

const cosine = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0); // vectors are L2-normalised

/** Flags later near-duplicates within a module (a verified question is never flagged). */
export async function flagModuleDuplicates(moduleId) {
  const questions = await prisma.questions.findMany({
    where: { module_id: moduleId, status: { in: ['checked', 'verified', 'unverified'] } },
    orderBy: [{ status: 'desc' }, { created_at: 'asc' }], // verified first, so it is the one kept
  });
  if (questions.length < 2) return { flagged: 0 };
  const vectors = await embedTexts(questions.map((q) => `${q.stem}\nAnswer: ${q.correct_option_text}`), 'SEMANTIC_SIMILARITY');
  let flagged = 0;
  const keptIdx = [];
  for (let i = 0; i < questions.length; i += 1) {
    const twin = keptIdx.find((k) => cosine(vectors[i], vectors[k]) >= DUPLICATE_SIMILARITY);
    if (twin !== undefined && questions[i].status !== 'verified') {
      await prisma.questions.update({
        where: { id: questions[i].id },
        data: { status: 'flagged', check_notes: `Near-duplicate of: "${questions[twin].stem.slice(0, 140)}"` },
      });
      flagged += 1;
    } else {
      keptIdx.push(i);
    }
  }
  return { flagged };
}

/**
 * Builds a module's pool: write and check questions for each approved lesson
 * that has fewer than its share, then flag near-duplicates.
 */
export async function buildModulePool({ moduleId, userId = null, force = false, onLesson } = {}) {
  const module = await prisma.modules.findUniqueOrThrow({
    where: { id: moduleId },
    include: { lessons: { where: { status: 'approved' }, orderBy: { sort_order: 'asc' } } },
  });
  if (!module.lessons.length) throw new AppError('This module has no approved lessons.', 409);
  const perLesson = questionsPerLesson(module.lessons.length);
  let costUsd = 0;
  for (const l of module.lessons) {
    const have = await prisma.questions.count({ where: { lesson_id: l.id, status: { in: ['checked', 'verified'] } } });
    if (have >= perLesson && !force) {
      onLesson?.({ lesson: l, skipped: true });
      continue;
    }
    const w = await writeLessonQuestions({ lessonId: l.id, count: perLesson, userId, regenerate: force });
    const v = await verifyLessonQuestions({ lessonId: l.id, userId });
    costUsd += w.costUsd + v.costUsd;
    onLesson?.({ lesson: l, written: w.written, dropped: w.dropped.length, checked: v.checked, flagged: v.flagged, cost: w.costUsd + v.costUsd });
  }
  const dup = await flagModuleDuplicates(moduleId);
  return { costUsd, duplicatesFlagged: dup.flagged };
}

/** SuperAdmin approves a module's pool: every checked question goes live. */
export async function approvePool({ moduleId, userId }) {
  const module = await prisma.modules.findUniqueOrThrow({ where: { id: moduleId } });
  if (module.status !== 'published') throw new AppError('Publish the module before approving its quiz questions.', 409);
  const r = await prisma.questions.updateMany({
    where: { module_id: moduleId, status: 'checked' },
    data: { status: 'verified', approved_by: userId, approved_at: new Date() },
  });
  return { approved: r.count };
}

/** Pool counts per status for one module. */
export async function poolCounts(moduleId) {
  const rows = await prisma.questions.groupBy({ by: ['status'], where: { module_id: moduleId }, _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
}
