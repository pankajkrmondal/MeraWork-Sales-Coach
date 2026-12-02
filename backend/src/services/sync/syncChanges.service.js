/**
 * Daily website sync, steps after change detection (doc 09 step 6.5, doc 11
 * section 5). For every new or changed page the nightly run queues ONE approval
 * item with a proposal:
 *   - the line diff (changed pages) or the page start (new pages)
 *   - a Tier 1 classification (sync_classify): new_feature | changed_fact | wording
 *   - affected content: lessons built from the page and quiz questions built from
 *     its outgoing chunks or from those lessons (changed facts only)
 *   - for a new feature, a Tier 3 draft lesson (sync_new_chapter)
 * Pages that left the sitemap are queued as "removed".
 *
 * Nothing changes for learners until a SuperAdmin approves:
 *   approve → the page is re-indexed (outgoing chunks superseded, new chunks
 *             embedded) and, if the page was part of the published course, its
 *             new chunks are published; a removed page is retired
 *   reject  → nothing changes; the old chunks stay as they are
 * Flagged lessons and questions are listed for the reviewer to edit by hand.
 */
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { callAI } from '../../ai/gateway.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { syncChapterSchema, syncClassifySchema } from '../../ai/schemas/sync.js';
import AppError from '../../utils/AppError.js';
import { indexSource, pageChunks } from '../ingestion/indexSource.service.js';
import { outgoingChunkIds, supersedeSourceChunks } from '../ingestion/kbStore.js';
import { emailConfigured, sendEmail } from '../email/email.service.js';

const MAX_DIFF_CHARS = 5000;
const MAX_PAGE_CHARS = 12000;

/** Line-level diff: lines only in the new text (added) and only in the old text (removed). */
export function textDiff(oldText = '', newText = '', maxChars = MAX_DIFF_CHARS) {
  const lines = (t) => String(t).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const before = lines(oldText);
  const after = lines(newText);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const cap = (list) => {
    const out = [];
    let n = 0;
    for (const l of list) {
      if (n + l.length > maxChars) break;
      out.push(l);
      n += l.length;
    }
    return out;
  };
  return {
    added: cap([...new Set(after.filter((l) => !beforeSet.has(l)))]),
    removed: cap([...new Set(before.filter((l) => !afterSet.has(l)))]),
  };
}

async function classifyChange({ product, source, diff, isNew }) {
  const prompt = loadPrompt('sync_classify', 1);
  const changeText = isNew
    ? `New page text:\n${(source.text || '').slice(0, MAX_DIFF_CHARS)}`
    : `Removed lines:\n${diff.removed.map((l) => `- ${l}`).join('\n') || '(none)'}\n\nAdded lines:\n${diff.added.map((l) => `+ ${l}`).join('\n') || '(none)'}`;
  const { data, costUsd } = await callAI({
    route: 'sync_classify',
    messages: [{
      role: 'user',
      content: renderPrompt(prompt.text, {
        product_name: product.name,
        page_title: source.title || source.url,
        page_url: source.url,
        change_kind: isNew ? 'This page is new on the website.' : 'This page changed. Lines that were removed and lines that were added:',
        change_text: changeText,
      }),
    }],
    schema: syncClassifySchema,
    schemaName: 'sync_classification',
    promptVersion: prompt.version,
  });
  return { ...data, costUsd };
}

async function draftChapter({ product, program, source, classification }) {
  const modules = await prisma.modules.findMany({
    where: { program_id: program.id },
    select: { sort_order: true, title: true },
    orderBy: { sort_order: 'asc' },
  });
  const prompt = loadPrompt('sync_new_chapter', 1);
  const { data, costUsd } = await callAI({
    route: 'sync_new_chapter',
    messages: [{
      role: 'user',
      content: renderPrompt(prompt.text, {
        program_name: program.name,
        product_name: product.name,
        feature_name: classification.feature_name || source.title || 'a new feature',
        modules_block: modules.map((m) => `${m.sort_order}. ${m.title}`).join('\n'),
        page_title: source.title || source.url,
        page_url: source.url,
        page_text: (source.text || '').slice(0, MAX_PAGE_CHARS),
      }),
    }],
    schema: syncChapterSchema,
    schemaName: 'sync_chapter',
    promptVersion: prompt.version,
  });
  return { ...data, costUsd };
}

/** Lessons built from this page, and questions resting on its outgoing chunks or on those lessons. */
export async function affectedContent({ productId, url, chunkIds = [], includeLessonQuestions = true }) {
  const lessons = await prisma.lessons.findMany({
    where: {
      module: { program: { product_id: productId } },
      OR: [{ source_refs: { array_contains: [{ url }] } }, { plan: { path: ['source_urls'], array_contains: [url] } }],
    },
    select: { id: true, title: true, status: true, module: { select: { id: true, sort_order: true, title: true, status: true } } },
  });
  const lessonIds = lessons.map((l) => l.id);
  const or = [];
  if (chunkIds.length) or.push({ source_chunk_ids: { hasSome: chunkIds } });
  if (includeLessonQuestions && lessonIds.length) or.push({ lesson_id: { in: lessonIds } });
  const questions = or.length
    ? await prisma.questions.findMany({
        where: { status: { not: 'retired' }, module: { program: { product_id: productId } }, OR: or },
        select: { id: true, stem: true, status: true, lesson_id: true },
        take: 200,
      })
    : [];
  return {
    lessons: lessons.map((l) => ({ id: l.id, title: l.title, status: l.status, module: l.module })),
    questions: questions.map((q) => ({ id: q.id, stem: q.stem.slice(0, 200), status: q.status, lesson_id: q.lesson_id })),
  };
}

/**
 * Builds and queues the approval item for one new or changed page. AI failures
 * (for example the daily cap) still queue the item, with the error noted.
 */
export async function queuePageChange({ product, program, source, oldText, isNew }) {
  const diff = isNew ? { added: [], removed: [] } : textDiff(oldText, source.text);
  const { hashes } = pageChunks(source.text || '', source.title);
  const outgoing = isNew ? [] : await outgoingChunkIds(source.id, hashes);
  const published = isNew ? 0 : await prisma.kb_chunks.count({ where: { source_id: source.id, status: 'published' } });

  const proposal = { diff, outgoing_chunk_ids: outgoing, publish_on_approval: published > 0, cost_usd: 0 };
  let changeType = isNew ? 'new_page' : 'changed_fact';
  let summary = isNew ? `New page: ${source.title || source.url}` : `Page text changed: ${source.title || source.url}`;
  try {
    const c = await classifyChange({ product, source, diff, isNew });
    proposal.classification = { change_type: c.change_type, summary: c.summary, changed_facts: c.changed_facts, feature_name: c.feature_name };
    proposal.cost_usd += c.costUsd;
    changeType = c.change_type;
    summary = c.summary || summary;
  } catch (err) {
    proposal.error = `Classification failed: ${err.message}`;
    logger.warn('Sync: classification failed', { url: source.url, error: err.message });
  }

  if (changeType !== 'wording') {
    proposal.affected = await affectedContent({
      productId: product.id,
      url: source.url,
      chunkIds: outgoing,
      includeLessonQuestions: changeType === 'changed_fact',
    });
  }
  if (changeType === 'new_feature' && program) {
    try {
      const ch = await draftChapter({ product, program, source, classification: proposal.classification || {} });
      proposal.chapter = { title: ch.title, suggested_module: ch.suggested_module, content_md: ch.content_md, key_points: ch.key_points };
      proposal.cost_usd += ch.costUsd;
    } catch (err) {
      proposal.error = [proposal.error, `Chapter draft failed: ${err.message}`].filter(Boolean).join(' ');
      logger.warn('Sync: chapter draft failed', { url: source.url, error: err.message });
    }
  }

  // One open item per page: a newer change replaces the pending one
  await prisma.content_updates.updateMany({
    where: { product_id: product.id, source_id: source.id, status: 'pending' },
    data: { status: 'superseded' },
  });
  return prisma.content_updates.create({
    data: { product_id: product.id, source_id: source.id, url: source.url, change_type: changeType, summary: summary.slice(0, 1000), proposal },
  });
}

/** Known pages that left the sitemap: queued for review, never retired automatically. */
export async function queueRemovedPages(product, liveUrls) {
  const live = new Set(liveUrls);
  const gone = await prisma.kb_sources.findMany({
    where: { product_id: product.id, source_type: 'website', status: 'active', url: { notIn: [...live] } },
    select: { id: true, url: true, title: true },
  });
  const created = [];
  for (const s of gone) {
    const open = await prisma.content_updates.findFirst({ where: { source_id: s.id, status: 'pending', change_type: 'removed' } });
    if (open) continue;
    const affected = await affectedContent({ productId: product.id, url: s.url, includeLessonQuestions: true });
    created.push(await prisma.content_updates.create({
      data: {
        product_id: product.id,
        source_id: s.id,
        url: s.url,
        change_type: 'removed',
        summary: `Page no longer in the sitemap: ${s.title || s.url}`,
        proposal: { affected },
      },
    }));
  }
  return created;
}

/** Summary email to the SuperAdmins (SC_ALERT_EMAILS) when there is something to review. */
export async function sendSyncSummary({ product, stats, updates }) {
  if (!updates.length && !stats.failed) return { sent: false, reason: 'nothing to report' };
  const to = config.email.alertRecipients;
  if (!to.length || !emailConfigured()) return { sent: false, reason: 'no recipients or email not configured' };
  const byType = updates.reduce((m, u) => ({ ...m, [u.change_type]: (m[u.change_type] || 0) + 1 }), {});
  const lines = updates.map((u) => {
    const a = u.proposal?.affected;
    const flags = a ? ` (lessons: ${a.lessons.length}, questions: ${a.questions.length})` : '';
    return `- [${u.change_type}] ${u.summary}${flags}\n  ${u.url}`;
  });
  const text = [
    `Website sync for ${product.name}: ${stats.checked} pages checked, ${stats.changed} changed, ${stats.added} new, ${stats.failed} could not be fetched.`,
    '',
    updates.length ? `${updates.length} item(s) wait for review in Admin → Website updates: ${Object.entries(byType).map(([k, v]) => `${v} ${k}`).join(', ')}.` : 'Nothing to review.',
    '',
    ...lines,
    '',
    'Nothing changes for learners until an item is approved.',
  ].join('\n');
  await sendEmail({ to, subject: `Sales Coach: ${updates.length} website change(s) to review (${product.name})`, text });
  return { sent: true };
}

/**
 * Applies a SuperAdmin decision. Approve: re-index the page and publish its new
 * chunks when the page was part of the published course; a removed page is
 * retired. Reject: nothing changes.
 */
export async function reviewContentUpdate({ id, decision, userId, organizationId }) {
  const update = await prisma.content_updates.findFirst({
    where: { id, product: { organization_id: organizationId } },
  });
  if (!update) throw new AppError('Update not found.', 404);
  if (update.status !== 'pending') throw new AppError('This update has already been reviewed.', 409);

  const result = { indexed: null, published: 0, retired: false };
  if (decision === 'approved' && update.source_id) {
    if (update.change_type === 'removed') {
      await prisma.kb_sources.update({ where: { id: update.source_id }, data: { status: 'removed' } });
      result.retired = (await supersedeSourceChunks(update.source_id, [])).length;
    } else {
      result.indexed = await indexSource(update.source_id);
      if (update.proposal?.publish_on_approval) {
        result.published = await prisma.kb_chunks.updateMany({
          where: { source_id: update.source_id, status: 'draft' },
          data: { status: 'published' },
        }).then((r) => r.count);
      }
    }
  }
  const reviewed = await prisma.content_updates.update({
    where: { id: update.id },
    data: { status: decision, reviewed_by: userId, reviewed_at: new Date() },
  });
  logger.info('Content update reviewed', { id, decision, ...result, indexed: result.indexed && { chunks: result.indexed.chunks, embedded: result.indexed.embedded } });
  return { update: reviewed, result };
}
