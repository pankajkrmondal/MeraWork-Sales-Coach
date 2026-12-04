/**
 * Admin → Products (G2): add a product with its website, edit its setup, and run
 * the onboarding steps from the screen instead of CLI scripts.
 */
import prisma from '../../config/database.js';
import { ROLES } from '../../config/roles.js';
import { defaultProgramSettings, RUBRIC } from '../../config/programDefaults.js';
import { QUEUES } from '../../queues/index.js';
import { enqueue } from '../../queues/enqueue.js';
import AppError from '../../utils/AppError.js';
import { slugify } from '../users/policy.js';
import { targetOrganization } from '../users/users.service.js';
import { effectiveSettings, loadProductData, SETTINGS_KEYS } from './productData.js';
import { isStepBusy, objectionGroupsFor, ONBOARDING_STEPS, setStepState, STEP_COST_PER_ITEM } from './onboarding.service.js';

/** "https://Example.com/x" → "https://example.com/sitemap.xml" */
export function defaultSitemap(websiteUrl) {
  if (!websiteUrl) return null;
  const u = new URL(websiteUrl);
  return `${u.origin}/sitemap.xml`;
}

/** Path prefixes as the sync expects them: "/blog/" (leading and trailing slash, no duplicates). */
export function normalizePaths(paths = []) {
  const out = [];
  for (const raw of paths) {
    let p = String(raw || '').trim();
    if (!p) continue;
    if (/^https?:\/\//i.test(p)) p = new URL(p).pathname;
    if (!p.startsWith('/')) p = `/${p}`;
    if (!p.endsWith('/')) p = `${p}/`;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

async function uniqueSlug(orgId, name) {
  const base = slugify(name) || 'product';
  for (let i = 1; i < 100; i += 1) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const taken = await prisma.products.findUnique({ where: { organization_id_slug: { organization_id: orgId, slug } }, select: { id: true } });
    if (!taken) return slug;
  }
  throw new AppError('Could not find a free short name for this product.', 409);
}

/** Creates the product and its sales program with the six readiness dimensions. */
export async function createProduct(actor, body) {
  const org = await targetOrganization(actor, body.organizationId);
  if (org.status === 'disabled') throw new AppError('This company is disabled.', 409);
  const name = body.name.trim();
  const clash = await prisma.products.findFirst({ where: { organization_id: org.id, name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
  if (clash) throw new AppError(`A product called "${name}" already exists.`, 409);

  const slug = await uniqueSlug(org.id, name);
  const websiteUrl = body.website_url || null;
  return prisma.$transaction(async (tx) => {
    const product = await tx.products.create({
      data: {
        organization_id: org.id,
        name,
        slug,
        website_url: websiteUrl,
        sitemap_url: body.sitemap_url || defaultSitemap(websiteUrl),
        exclude_paths: normalizePaths(body.exclude_paths),
        status: 'draft',
        // G2c: new products read JavaScript pages in a browser when needed
        settings: { website: { fetch_mode: 'auto', max_pages: 300 } },
      },
    });
    const program = await tx.programs.create({
      data: {
        organization_id: org.id,
        product_id: product.id,
        type: 'sales',
        name: `${name} Sales Coach`,
        counterpart: 'buyer',
        settings: defaultProgramSettings(name),
      },
    });
    await tx.rubric_dimensions.createMany({
      data: RUBRIC.map((d, i) => ({ program_id: program.id, key: d.key, name: d.name, weight: 1, sort_order: i, anchors: d.anchors })),
    });
    // A product manager who adds a product could not see it otherwise (only org admins create, but keep it safe)
    if (actor.role === ROLES.PRODUCT_MANAGER) {
      await tx.product_assignments.create({ data: { organization_id: org.id, user_id: actor.id, product_id: product.id } });
    }
    return { product, program };
  });
}

/** Name, website, sitemap and excluded paths. */
export async function updateProduct(productId, body) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  const data = {};
  if (body.name !== undefined) {
    const name = body.name.trim();
    const clash = await prisma.products.findFirst({
      where: { organization_id: product.organization_id, id: { not: product.id }, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (clash) throw new AppError(`A product called "${name}" already exists.`, 409);
    data.name = name;
  }
  if (body.website_url !== undefined) data.website_url = body.website_url || null;
  if (body.sitemap_url !== undefined) data.sitemap_url = body.sitemap_url || null;
  if (body.exclude_paths !== undefined) data.exclude_paths = normalizePaths(body.exclude_paths);
  return prisma.products.update({ where: { id: product.id }, data });
}

/**
 * Saves parts of the setup. A part set to null is cleared, so the data file
 * (if any) applies again.
 */
export async function saveSettings(productId, parts) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  const settings = { ...(product.settings || {}) };
  const allowed = Object.values(SETTINGS_KEYS);
  for (const [key, value] of Object.entries(parts)) {
    if (!allowed.includes(key)) continue;
    if (value === null) delete settings[key];
    else settings[key] = key === 'course' ? { ...value, exclude_paths: normalizePaths(value.exclude_paths || []) } : value;
  }
  const updated = await prisma.products.update({ where: { id: product.id }, data: { settings } });
  return effectiveSettings(updated);
}

/** Everything the Products screen shows for one product. */
export async function productSetup(productId) {
  const product = await prisma.products.findUniqueOrThrow({
    where: { id: productId },
    include: { programs: { where: { type: 'sales' }, select: { id: true, name: true, status: true } } },
  });
  const program = product.programs[0] || null;
  const [sources, chunks, segments, objections, personas, modules] = await Promise.all([
    prisma.kb_sources.groupBy({ by: ['source_type', 'status'], where: { product_id: product.id }, _count: { _all: true } }),
    prisma.kb_chunks.groupBy({ by: ['status'], where: { product_id: product.id }, _count: { _all: true } }),
    prisma.product_segments.groupBy({ by: ['status'], where: { product_id: product.id }, _count: { _all: true } }),
    prisma.objections.groupBy({ by: ['status'], where: { product_id: product.id }, _count: { _all: true } }),
    program ? prisma.personas.groupBy({ by: ['status'], where: { program_id: program.id }, _count: { _all: true } }) : [],
    program ? prisma.modules.groupBy({ by: ['status'], where: { program_id: program.id }, _count: { _all: true } }) : [],
  ]);
  const byStatus = (rows) => Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  const { settings, origin } = effectiveSettings(product);

  const segmentCount = (settings.segments || []).length;
  const dimensions = [...new Set((settings.segments || []).map((s) => s.dimension))];
  const estimates = {
    ingest: 0.05,
    segments: round(segmentCount * STEP_COST_PER_ITEM.segments),
    objections: round(objectionGroupsFor(settings.objection_groups, dimensions).length * STEP_COST_PER_ITEM.objections),
    personas: round((settings.personas || []).length * STEP_COST_PER_ITEM.personas),
  };

  return {
    product: {
      id: product.id,
      organization_id: product.organization_id,
      name: product.name,
      slug: product.slug,
      website_url: product.website_url,
      sitemap_url: product.sitemap_url,
      exclude_paths: product.exclude_paths || [],
      status: product.status,
      created_at: product.created_at,
    },
    program,
    settings,
    origin,
    onboarding: product.onboarding || {},
    estimates,
    counts: {
      sources: sources.map((s) => ({ type: s.source_type, status: s.status, count: s._count._all })),
      chunks: byStatus(chunks),
      segments: byStatus(segments),
      objections: byStatus(objections),
      personas: byStatus(personas),
      modules: byStatus(modules),
    },
  };
}

/** Queues one onboarding step. Refuses while the same step is still queued or running. */
export async function startStep(user, productId, step, { force = false } = {}) {
  if (!ONBOARDING_STEPS.includes(step)) throw new AppError('Unknown step.', 404);
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  const state = product.onboarding?.[step];
  if (isStepBusy(state)) throw new AppError('This step is already running. Wait for it to finish.', 409);
  if (step === 'ingest' && !product.sitemap_url && !product.website_url) {
    const docs = await prisma.kb_sources.count({ where: { product_id: product.id, source_type: 'document', status: 'active' } });
    if (!docs) throw new AppError('Add a website or upload a document first.', 409);
  }
  if (step === 'personas' && !(loadProductData(product, 'personas', []) || []).length) {
    throw new AppError('Add persona presets and save them first.', 409);
  }
  const jobId = await enqueue(
    QUEUES.ONBOARDING,
    `onboard-${step}`,
    { productId: product.id, step, userId: user.id, force },
    { jobId: `onboard-${step}-${product.id}-${Date.now()}`, attempts: 1 },
  );
  await setStepState(product.id, step, {
    state: 'queued',
    job_id: jobId,
    queued_at: new Date().toISOString(),
    started_at: null,
    finished_at: null,
    error: null,
    by: user.id,
  });
  return { jobId };
}

function round(n) {
  return Math.round(n * 100) / 100;
}
