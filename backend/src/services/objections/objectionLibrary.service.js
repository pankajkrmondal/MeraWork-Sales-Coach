/**
 * Objection and FAQ library v1 from the website (Road-Map doc 09 step 1.10,
 * doc 11 sections 3.2 and 8). One Tier 3 call per group of sources:
 *  - website groups: comparison pages, trust pages, pricing pages, case studies…
 *  - segment groups: the objections and FAQs of one dimension's segment profiles
 * Output is checked in code (source URLs, segment tags, no discounts) and stored
 * as drafts; a SuperAdmin approves each item. Regenerating a group replaces its
 * drafts and never touches approved or rejected items.
 */
import prisma from '../../config/database.js';
import logger from '../../config/logger.js';
import { callAI } from '../../ai/gateway.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { OBJECTION_CATEGORIES, objectionLibrarySchema } from '../../ai/schemas/objectionLibrary.js';
import { sha256 } from '../../utils/hash.js';
import { segmentTag } from '../segments/segmentRegistry.js';

const PROMPT = { name: 'objection_library', version: 1 };

// Discount talk must never reach learners (doc 13, decision on pricing)
const DISCOUNT_PATTERN = /\bdiscount|\bcoupon|\bpromo(tion)?\b|\bpromo code|\bspecial offer|\d+\s?% off\b/i;

/**
 * Keeps only items that cite at least one provided source, drops tags outside
 * the known list, and removes items that mention discounts.
 * @returns {{ kept: object[], dropped: { item: object, reason: string }[] }}
 */
export function sanitizeItems(items, { allowedUrls, allowedTags }) {
  const urls = new Set(allowedUrls);
  const tags = new Set(allowedTags);
  const kept = [];
  const dropped = [];
  const seen = new Set();
  for (const item of items) {
    const sourceUrls = [...new Set(item.source_urls.filter((u) => urls.has(u)))];
    if (!sourceUrls.length) {
      dropped.push({ item, reason: 'no valid source URL' });
      continue;
    }
    const text = `${item.objection} ${item.response} ${item.proof_point}`;
    if (DISCOUNT_PATTERN.test(text)) {
      dropped.push({ item, reason: 'mentions a discount or promotion' });
      continue;
    }
    const clean = {
      category: OBJECTION_CATEGORIES.includes(item.category) ? item.category : 'other',
      objection: item.objection.trim(),
      response: item.response.trim(),
      proof_point: item.proof_point.trim() || null,
      competitor: item.competitor.trim() || null,
      segment_tags: [...new Set(item.segment_tags.filter((t) => tags.has(t)))],
      source_urls: sourceUrls,
    };
    const hash = objectionHash(clean);
    if (seen.has(hash)) continue;
    seen.add(hash);
    kept.push({ ...clean, content_hash: hash });
  }
  return { kept, dropped };
}

export function objectionHash({ category, objection, response }) {
  return sha256(`${category}\n${objection.toLowerCase()}\n${response.toLowerCase()}`);
}

/** Source blocks for a website group: listed URLs and/or every page under a URL prefix. */
async function websiteGroupSources(productId, group) {
  const where = { product_id: productId, status: 'active', text: { not: null } };
  const or = [];
  if (group.urls?.length) or.push({ url: { in: group.urls } });
  if (group.url_prefix) or.push({ url: { startsWith: group.url_prefix } });
  const rows = await prisma.kb_sources.findMany({ where: { ...where, OR: or }, orderBy: { url: 'asc' } });
  const missing = (group.urls || []).filter((u) => !rows.some((r) => r.url === u));
  if (missing.length) logger.warn('Objection group: pages not ingested', { group: group.key, missing });
  return rows
    .filter((r) => r.url !== group.url_prefix) // the index page itself only lists the others
    .map((r) => ({ url: r.url, body: `${r.title ? `${r.title}\n\n` : ''}${r.text}` }));
}

/** Source blocks for a segment group: the objections and FAQs of one dimension's profiles. */
async function segmentGroupSources(productId, dimension) {
  const segments = await prisma.product_segments.findMany({
    where: { product_id: productId, dimension, status: { in: ['draft', 'approved'] }, source_url: { not: null } },
    orderBy: { name: 'asc' },
  });
  return segments
    .filter((s) => s.profile?.objections?.length || s.profile?.faqs?.length)
    .map((s) => ({
      url: s.source_url,
      body: JSON.stringify({
        segment: s.name,
        segment_tag: segmentTag(s.dimension, s.name),
        summary: s.profile.summary,
        objections: s.profile.objections,
        faqs: s.profile.faqs,
        proof_points: s.profile.proof_points,
      }),
    }));
}

/**
 * Builds one library group and stores its items as drafts.
 * @param {object} p
 * @param {string} p.productId
 * @param {{ key: string, label: string, focus: string, target: string, urls?: string[], url_prefix?: string, dimension?: string }} p.group
 * @param {string} p.pricingRule
 */
export async function buildObjectionGroup({ productId, group, pricingRule, userId = null }) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  const sources = group.dimension
    ? await segmentGroupSources(productId, group.dimension)
    : await websiteGroupSources(productId, group);
  if (!sources.length) throw new Error(`No source material for group ${group.key}`);

  const allSegments = await prisma.product_segments.findMany({
    where: { product_id: productId },
    select: { dimension: true, name: true },
  });
  const allowedTags = allSegments.map((s) => segmentTag(s.dimension, s.name)).sort();

  const prompt = loadPrompt(PROMPT.name, PROMPT.version);
  const system = renderPrompt(prompt.text, {
    product_name: product.name,
    group_label: group.label,
    group_focus: group.focus,
    pricing_rule: pricingRule,
    allowed_categories: OBJECTION_CATEGORIES.join(', '),
    allowed_segment_tags: allowedTags.join(', '),
    target_count: group.target,
  });
  const content = sources.map((s) => `<source url="${s.url}">\n${s.body}\n</source>`).join('\n\n');

  const { data, model, costUsd, cached } = await callAI({
    route: 'objection_library',
    system,
    messages: [{ role: 'user', content }],
    schema: objectionLibrarySchema,
    schemaName: 'objection_library',
    promptVersion: prompt.version,
    userId,
  });

  const { kept, dropped } = sanitizeItems(data.items, { allowedUrls: sources.map((s) => s.url), allowedTags });
  for (const d of dropped) logger.warn('Objection dropped', { group: group.key, reason: d.reason, objection: d.item.objection });

  // Replace this group's drafts; approved and rejected items stay as they are
  const keptHashes = kept.map((k) => k.content_hash);
  await prisma.$transaction(async (tx) => {
    await tx.objections.deleteMany({
      where: { product_id: productId, group_key: group.key, status: 'draft', content_hash: { notIn: keptHashes } },
    });
    for (const item of kept) {
      const existing = await tx.objections.findUnique({
        where: { product_id_content_hash: { product_id: productId, content_hash: item.content_hash } },
      });
      if (existing) continue; // same item already stored (any status)
      await tx.objections.create({
        data: {
          organization_id: product.organization_id,
          product_id: productId,
          ...item,
          group_key: group.key,
          source_type: 'website',
          prompt_version: prompt.version,
          model,
        },
      });
    }
  });

  return { group: group.key, sources: sources.length, kept: kept.length, dropped, costUsd, cached };
}
