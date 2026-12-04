/**
 * Product onboarding from the admin screen (G2). Each step was a CLI script
 * (ingest-website, build-segments, build-objections, build-personas); here it runs
 * as a worker job on the "onboarding" queue, and its last run is kept in
 * products.onboarding so the screen shows state, result and error.
 *
 *   ingest      register segment pages, read the website (sitemap), index every
 *               active page and uploaded document, tag chunks with segments
 *   segments    one Tier 3 call per segment page: segment profile drafts
 *   objections  one Tier 3 call per objection group (+ one per segment dimension)
 *   personas    one Tier 3 call per persona preset not built yet
 *
 * AI output is always a draft; nothing reaches learners until it is approved.
 */
import prisma from '../../config/database.js';
import logger from '../../config/logger.js';
import AppError from '../../utils/AppError.js';
import { assertBalanceAboveFloor, runPool } from '../../utils/bulkJob.js';
import { syncWebsiteSources } from '../sync/websiteSync.service.js';
import { indexSource } from '../ingestion/indexSource.service.js';
import { registerSegments, SEGMENT_DIMENSIONS, tagChunksWithSegments } from '../segments/segmentRegistry.js';
import { buildSegmentProfile } from '../segments/segmentProfile.service.js';
import { buildObjectionGroup } from '../objections/objectionLibrary.service.js';
import { buildPersona, combinationHash } from '../roleplay/persona.service.js';
import { loadProductData } from './productData.js';

export const ONBOARDING_STEPS = Object.freeze(['ingest', 'segments', 'objections', 'personas']);

/** Rough AI cost per item, as in the CLI scripts (USD). */
export const STEP_COST_PER_ITEM = Object.freeze({ ingest: 0, segments: 0.1, objections: 0.3, personas: 0.09 });

/** Used when a product has no segment_groups setting (same text as MeraWork's). */
export const DEFAULT_SEGMENT_GROUPS = Object.freeze({
  focus: 'Merge the objections and FAQs from these {{dimension}} segment profiles into one library. Keep segment-specific objections tagged with their segments; merge duplicates across segments and keep all their tags.',
  target: '15 to 25',
});

const MAX_ERRORS_IN_A_ROW = 10; // bulk job rule (doc 09, section 8)
// A step left "queued" or "running" this long is taken as dead (worker restarted)
export const STALE_AFTER_MS = 2 * 60 * 60 * 1000;

/** Merges `patch` into products.onboarding[step] in one statement (no lost updates). */
export async function setStepState(productId, step, patch) {
  await prisma.$executeRawUnsafe(
    `UPDATE products
        SET onboarding = jsonb_set(COALESCE(onboarding, '{}'::jsonb), ARRAY[$2::text],
                                   COALESCE(onboarding -> $2::text, '{}'::jsonb) || $3::jsonb)
      WHERE id = $1::uuid`,
    productId,
    step,
    JSON.stringify(patch),
  );
}

/**
 * True while a step's last run is queued or running and not stale. A long run
 * (G3 Build academy) refreshes `heartbeat_at`, so it is never taken as dead while it works.
 */
export function isStepBusy(state, now = Date.now()) {
  if (!state || !['queued', 'running'].includes(state.state)) return false;
  const since = Date.parse(state.heartbeat_at || state.started_at || state.queued_at || 0);
  return Number.isFinite(since) && now - since < STALE_AFTER_MS;
}

/** Objection groups for a product: its own groups plus one per segment dimension in use. */
export function objectionGroupsFor(config, dimensions) {
  const own = Array.isArray(config?.groups) ? config.groups : [];
  const seg = { ...DEFAULT_SEGMENT_GROUPS, ...(config?.segment_groups || {}) };
  const segmentGroups = dimensions
    .filter((d) => SEGMENT_DIMENSIONS.includes(d))
    .map((dimension) => ({
      key: `segments:${dimension}`,
      label: `Segment objections by ${dimension}`,
      focus: seg.focus.replace('{{dimension}}', dimension),
      target: seg.target,
      dimension,
    }));
  return [...own, ...segmentGroups];
}

async function product(productId) {
  return prisma.products.findUniqueOrThrow({ where: { id: productId } });
}

// ── Steps ─────────────────────────────────────────────────────────────

/** Segment pages, website and documents into the knowledge base. Embeddings only (cents). */
export async function runIngest(productId) {
  const p = await product(productId);
  const result = { segments: null, website: null, indexed: 0, chunks: 0, embedded: 0, tagged: 0, failed: [] };

  const segments = loadProductData(p, 'segments', []) || [];
  if (segments.length) result.segments = await registerSegments(p.id, segments);

  if (p.sitemap_url || p.website_url) {
    const stats = await syncWebsiteSources(p.id, { initial: true, email: false });
    result.website = {
      checked: stats.checked,
      added: stats.added,
      changed: stats.changed,
      unchanged: stats.unchangedText,
      failed: stats.failed,
      browser: stats.browser, // pages read with the headless browser (G2c)
      discovery: stats.discovery, // sitemap | crawl
      truncated: stats.truncated, // crawl stopped at the page limit
    };
  }

  const sources = await prisma.kb_sources.findMany({
    where: { product_id: p.id, status: 'active', text: { not: null } },
    select: { id: true, url: true },
    orderBy: { url: 'asc' },
  });
  if (!sources.length) {
    throw new AppError('Nothing to index: add a website or upload a document first.', 409);
  }
  let errorsInARow = 0;
  for (const s of sources) {
    try {
      const r = await indexSource(s.id);
      result.indexed += 1;
      result.chunks += r.chunks;
      result.embedded += r.embedded;
      errorsInARow = 0;
    } catch (err) {
      result.failed.push({ url: s.url, error: err.message.slice(0, 300) });
      errorsInARow += 1;
      if (errorsInARow >= MAX_ERRORS_IN_A_ROW) throw new Error(`Stopped after ${MAX_ERRORS_IN_A_ROW} errors in a row. Last: ${err.message}`);
    }
  }
  result.tagged = (await tagChunksWithSegments({ productId: p.id })).updated;
  result.failed = result.failed.slice(0, 20);
  return result;
}

/** Segment profile drafts for every registered segment page. */
export async function runSegments(productId, { userId = null, force = false } = {}) {
  const p = await product(productId);
  const listed = loadProductData(p, 'segments', []) || [];
  if (listed.length) await registerSegments(p.id, listed);
  const segments = await prisma.product_segments.findMany({
    where: { product_id: p.id, source_url: { not: null } },
    orderBy: [{ dimension: 'asc' }, { name: 'asc' }],
  });
  if (!segments.length) throw new AppError('No segment pages. Add them under Segment pages and save.', 409);

  const sources = new Map(
    (await prisma.kb_sources.findMany({ where: { product_id: p.id, url: { in: segments.map((s) => s.source_url) } } }))
      .map((s) => [s.url, s]),
  );
  const missing = segments.filter((s) => !sources.get(s.source_url)?.text);
  if (missing.length) {
    throw new AppError(`Pages not read yet, run "Read website and documents" first: ${missing.map((s) => s.source_url).slice(0, 5).join(', ')}`, 409);
  }
  await assertBalanceAboveFloor(STEP_COST_PER_ITEM.segments * segments.length);

  let costUsd = 0;
  let built = 0;
  let skipped = 0;
  const { failures } = await runPool(
    segments,
    (s) => buildSegmentProfile({ sourceId: sources.get(s.source_url).id, dimension: s.dimension, segmentName: s.name, userId, force }),
    {
      concurrency: 3,
      onDone: ({ value, error }) => {
        if (error) return;
        costUsd += value.costUsd || 0;
        if (value.skipped) skipped += 1;
        else built += 1;
      },
    },
  );
  return { segments: segments.length, built, skipped, costUsd: round(costUsd), failed: failures.map(failureView) };
}

/** Objection library drafts: the product's groups plus one per segment dimension. */
export async function runObjections(productId, { userId = null } = {}) {
  const p = await product(productId);
  const config = loadProductData(p, 'objection-groups', null);
  const facts = loadProductData(p, 'product', {}) || {};
  const dimensions = (await prisma.product_segments.groupBy({ by: ['dimension'], where: { product_id: p.id } })).map((d) => d.dimension);
  const groups = objectionGroupsFor(config, dimensions);
  if (!groups.length) throw new AppError('No objection groups and no segments. Add objection groups and save.', 409);
  await assertBalanceAboveFloor(STEP_COST_PER_ITEM.objections * groups.length);

  let costUsd = 0;
  let kept = 0;
  const { failures } = await runPool(
    groups,
    (group) => buildObjectionGroup({ productId: p.id, group, pricingRule: facts.pricing_rule || 'the prices stated in the material.', userId }),
    {
      concurrency: 3,
      onDone: ({ value, error }) => {
        if (error) return;
        costUsd += value.costUsd || 0;
        kept += value.kept || 0;
      },
    },
  );
  return { groups: groups.length, items: kept, costUsd: round(costUsd), failed: failures.map((f) => ({ name: f.item.key, error: f.error.slice(0, 300) })) };
}

/** Persona drafts for every preset that has no draft or approved persona yet. */
export async function runPersonas(productId, { userId = null } = {}) {
  const p = await product(productId);
  const presets = loadProductData(p, 'personas', []) || [];
  if (!presets.length) throw new AppError('No persona presets. Add them under Persona presets and save.', 409);
  const program = await prisma.programs.findFirst({ where: { product_id: p.id, type: 'sales' } });
  if (!program) throw new AppError('This product has no sales program.', 409);

  const todo = [];
  for (const preset of presets) {
    const existing = await prisma.personas.findFirst({
      where: {
        program_id: program.id,
        combination_hash: combinationHash(program.id, preset),
        is_certification: !!preset.is_certification,
        status: { in: ['draft', 'approved'] },
      },
      select: { id: true },
    });
    if (!existing) todo.push(preset);
  }
  if (!todo.length) return { presets: presets.length, built: 0, skipped: presets.length, costUsd: 0, failed: [] };
  await assertBalanceAboveFloor(STEP_COST_PER_ITEM.personas * todo.length);

  let costUsd = 0;
  let built = 0;
  const failed = [];
  for (const preset of todo) {
    try {
      const r = await buildPersona({ programId: program.id, spec: preset, kind: 'admin', isCertification: !!preset.is_certification, userId });
      costUsd += r.costUsd || 0;
      built += 1;
    } catch (err) {
      failed.push({ name: preset.key || preset.role, error: err.message.slice(0, 300) });
      if (/spending limit|paused for today/i.test(err.message)) break;
    }
  }
  return { presets: presets.length, built, skipped: presets.length - todo.length, costUsd: round(costUsd), failed };
}

const RUNNERS = { ingest: runIngest, segments: runSegments, objections: runObjections, personas: runPersonas };

/** Worker entry: runs one step and records its state, result or error. */
export async function runOnboardingJob(job) {
  const { productId, step, userId = null, force = false } = job.data;
  const run = RUNNERS[step];
  if (!run) throw new Error(`Unknown onboarding step: ${step}`);
  await setStepState(productId, step, { state: 'running', started_at: new Date().toISOString(), error: null });
  try {
    const result = await run(productId, { userId, force });
    await setStepState(productId, step, { state: 'done', finished_at: new Date().toISOString(), result, error: null });
    return result;
  } catch (err) {
    logger.error('Onboarding step failed', { productId, step, error: err.message });
    await setStepState(productId, step, { state: 'failed', finished_at: new Date().toISOString(), error: err.message.slice(0, 1000) });
    throw err;
  }
}

function round(n) {
  return Math.round(n * 10000) / 10000;
}
function failureView(f) {
  return { name: `${f.item.dimension}/${f.item.name}`, error: f.error.slice(0, 300) };
}
