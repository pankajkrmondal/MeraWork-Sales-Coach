/**
 * Lesson writing (Road-Map doc 09 step 2.3): one Tier 3 call per lesson,
 * grounded only in the lesson's planned pages and objection categories.
 * Lessons are stored as drafts; a SuperAdmin approves each one.
 */
import prisma from '../../config/database.js';
import logger from '../../config/logger.js';
import { callAI } from '../../ai/gateway.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { lessonSchema } from '../../ai/schemas/lesson.js';
import AppError from '../../utils/AppError.js';
import { sha256 } from '../../utils/hash.js';
import { mentionsDiscount, mentionsDiscountAmount } from '../../utils/contentGuards.js';
import { loadProductData } from '../products/productData.js';

const PROMPT = { name: 'lesson_write', version: 1 };
const MAX_OBJECTIONS = 25;

const KIND_GUIDANCE = {
  product:
    'Use these sections where the material supports them: what it is; why buyers care (name the roles that care most); how to show it in a demo; questions buyers ask, with answers; and the facts to remember.',
  segment:
    'Use these sections where the material supports them: who this buyer is and what they are measured on; what they worry about; what to show them and why; their questions and objections, with answers; and two or three example lines a salesperson could say.',
  skills:
    'Teach the sales technique itself (you may use widely accepted sales practice for the technique), then apply it to selling the product: how to do it with these buyers, an example talk track grounded in the material, and common mistakes to avoid. Every product fact in examples must come from the material.',
};

/**
 * The most relevant objection items for a lesson: first those citing the
 * lesson's own pages, then those tagged with the module's segments, approved
 * before draft; at most `max`.
 */
export function rankObjections(candidates, { lessonUrls = [], segmentTags = [], max = MAX_OBJECTIONS }) {
  const urls = new Set(lessonUrls);
  const tags = new Set(segmentTags);
  const score = (o) =>
    (o.source_urls.some((u) => urls.has(u)) ? 4 : 0) +
    (o.segment_tags.some((t) => tags.has(t)) ? 2 : 0) +
    (o.status === 'approved' ? 1 : 0);
  return candidates
    .map((o, i) => ({ o, i, s: score(o) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.o);
}

/** Material for one lesson: its planned pages and the most relevant objection library items. */
async function lessonMaterial(productId, plan, segmentTags) {
  const urls = plan.source_urls || [];
  const categories = plan.objection_categories || [];
  const pages = urls.length
    ? await prisma.kb_sources.findMany({ where: { product_id: productId, url: { in: urls } }, select: { url: true, title: true, text: true } })
    : [];
  const candidates = categories.length
    ? await prisma.objections.findMany({
        where: { product_id: productId, category: { in: categories }, status: { not: 'rejected' } },
        orderBy: { created_at: 'asc' },
      })
    : [];
  return { pages, objections: rankObjections(candidates, { lessonUrls: urls, segmentTags }) };
}

/**
 * Keeps only allowed source URLs and lists problems the reviewer must see.
 * @returns {{ sourceUrls: string[], warnings: string[] }}
 */
export function checkLessonOutput(output, allowedUrls) {
  const allowed = new Set(allowedUrls);
  const sourceUrls = [...new Set(output.source_urls.filter((u) => allowed.has(u)))];
  const warnings = [];
  const invented = output.source_urls.filter((u) => !allowed.has(u));
  if (invented.length) warnings.push(`Removed source URLs that were not supplied: ${invented.join(', ')}`);
  if (!sourceUrls.length && allowedUrls.length) warnings.push('The lesson cites no source page.');
  const pricingText = `${output.content_md}\n${output.key_points.join('\n')}`;
  if (mentionsDiscountAmount(pricingText)) {
    warnings.push('States a discount amount: remove it before approving (approval is blocked until then).');
  } else if (mentionsDiscount(pricingText)) {
    warnings.push('Mentions discounts: check it only says that none are offered.');
  }
  const words = output.content_md.split(/\s+/).filter(Boolean).length;
  if (words < 250) warnings.push(`Short lesson (${words} words).`);
  return { sourceUrls, warnings };
}

/**
 * Writes (or rewrites) one lesson.
 * @param {object} p
 * @param {string} p.lessonId
 * @param {string} [p.note]      reviewer instructions for a regeneration
 * @param {boolean} [p.regenerate] produce a new version even if the input is unchanged
 * @param {boolean} [p.force]    rewrite an approved lesson
 * @param {boolean} [p.dryRun]   build the prompt and return its size; no AI call, no write, any module status
 */
export async function writeLesson({ lessonId, note = '', regenerate = false, force = false, userId = null, dryRun = false }) {
  const lesson = await loadLessonForWriting(lessonId);
  const { module } = lesson;

  if (!dryRun) {
    if (module.status === 'draft') throw new AppError('Approve the course outline before writing lessons.', 409);
    if (module.status === 'published') throw new AppError('This module is published. Revise its lessons instead (Admin → Course → Revise).', 409);
    if (lesson.status === 'approved' && !force) return { skipped: true, costUsd: 0, cached: false, warnings: [] };
  }

  const written = await composeLesson({ lesson, note, regenerate, userId, dryRun });
  if (dryRun) return written;
  const { data, model, promptVersion, sourceUrls, warnings, costUsd, cached } = written;

  await prisma.lessons.update({
    where: { id: lesson.id },
    data: {
      content_md: data.content_md.trim(),
      key_points: data.key_points,
      source_refs: sourceUrls.map((url) => ({ url })),
      plan: { ...(lesson.plan || {}), warnings },
      status: 'draft',
      content_hash: sha256(data.content_md),
      prompt_version: promptVersion,
      model,
      generated_at: new Date(),
      approved_by: null,
      approved_at: null,
    },
  });
  return { skipped: false, costUsd, cached, warnings };
}

/** A lesson with what composeLesson needs: module, program, product and the module's lesson list. */
export function loadLessonForWriting(lessonId) {
  return prisma.lessons.findUniqueOrThrow({
    where: { id: lessonId },
    include: { module: { include: { program: { include: { product: true } }, lessons: { orderBy: { sort_order: 'asc' } } } } },
  });
}

/**
 * One Tier 3 lesson call from the lesson's planned pages (as stored now) and
 * objection items. Writes nothing: writeLesson stores the result in the lesson,
 * a lesson revision stores it in the revision.
 * @returns {Promise<{ data, model, promptVersion, sourceUrls, warnings, costUsd, cached } | { dryRun: true, inputTokens, pages, objections }>}
 */
export async function composeLesson({ lesson, note = '', regenerate = false, userId = null, dryRun = false }) {
  const { module } = lesson;
  const { program } = module;
  const { product } = program;

  const facts = loadProductData(product.slug, 'product', {});
  const outline = module.outline || {};
  const { pages, objections } = await lessonMaterial(product.id, lesson.plan || {}, outline.segment_tags || []);
  if (!pages.length && !objections.length) throw new AppError('This lesson has no source pages or objection items to write from.', 409);

  const prompt = loadPrompt(PROMPT.name, PROMPT.version);
  const system = renderPrompt(prompt.text, {
    program_name: program.name,
    product_name: product.name,
    module_number: module.sort_order,
    module_title: module.title,
    module_kind: module.kind,
    module_summary: outline.summary || '',
    module_objectives: (outline.objectives || []).map((o) => `- ${o}`).join('\n'),
    module_concepts: (outline.concepts || []).map((c) => `- ${c.id} ${c.name}: ${c.description}`).join('\n'),
    module_lessons: module.lessons.map((l) => `${l.sort_order}. ${l.title}: ${l.focus || ''}`).join('\n'),
    pricing_rule: facts.pricing_rule || 'the prices stated in the material.',
    kind_guidance: KIND_GUIDANCE[module.kind] || KIND_GUIDANCE.product,
  });

  const parts = [`Write lesson ${lesson.sort_order}: "${lesson.title}"`, `Focus: ${lesson.focus || ''}`];
  for (const p of pages) parts.push(`<source url="${p.url}">\n${p.title ? `${p.title}\n\n` : ''}${p.text}\n</source>`);
  for (const o of objections) {
    parts.push(
      `<objection category="${o.category}"${o.competitor ? ` competitor="${o.competitor}"` : ''} sources="${o.source_urls.join(' ')}">\n` +
        `Buyer: ${o.objection}\nReply: ${o.response}${o.proof_point ? `\nProof: ${o.proof_point}` : ''}\n</objection>`,
    );
  }
  if (note.trim()) parts.push(`<reviewer_note>\n${note.trim()}\n</reviewer_note>`);

  if (dryRun) {
    const inputTokens = Math.ceil((system.length + parts.join('\n\n').length) / 4);
    return { dryRun: true, inputTokens, pages: pages.length, objections: objections.length };
  }

  const { data, model, costUsd, cached } = await callAI({
    route: 'lesson_write',
    system,
    messages: [{ role: 'user', content: parts.join('\n\n') }],
    schema: lessonSchema,
    schemaName: 'lesson',
    promptVersion: prompt.version,
    userId,
    // A plain "regenerate" with unchanged input must still produce a new version
    cacheKeyParts: regenerate && !note.trim() ? { regeneration: Date.now() } : {},
  });

  const allowedUrls = [...new Set([...pages.map((p) => p.url), ...objections.flatMap((o) => o.source_urls)])];
  const { sourceUrls, warnings } = checkLessonOutput(data, allowedUrls);
  if (warnings.length) logger.warn('Lesson warnings', { lessonId: lesson.id, warnings });
  return { data, model, promptVersion: prompt.version, sourceUrls, warnings, costUsd, cached };
}

/** Writes every lesson of a module that is not approved yet, one at a time. */
export async function writeModuleLessons({ moduleId, userId = null, onLesson } = {}) {
  const lessons = await prisma.lessons.findMany({
    where: { module_id: moduleId, status: { not: 'approved' } },
    orderBy: { sort_order: 'asc' },
  });
  let costUsd = 0;
  const failures = [];
  for (const l of lessons) {
    try {
      const r = await writeLesson({ lessonId: l.id, userId });
      costUsd += r.costUsd;
      onLesson?.({ lesson: l, result: r });
    } catch (err) {
      failures.push({ lessonId: l.id, title: l.title, error: err.message });
      onLesson?.({ lesson: l, error: err });
      if (err instanceof AppError || err.name === 'BudgetExceededError') break; // not worth retrying the rest
    }
  }
  return { written: lessons.length - failures.length, failures, costUsd };
}
