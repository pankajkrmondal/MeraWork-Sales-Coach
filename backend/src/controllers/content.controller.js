/**
 * SuperAdmin content review (doc 13, "Nothing AI-generated reaches learners
 * without SuperAdmin approval"): segment profiles and the objection library.
 * One approval per item is enough; the approver and time are stored.
 */
import prisma from '../config/database.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';
import { objectionHash } from '../services/objections/objectionLibrary.service.js';
import { accessibleProductIds } from '../services/users/access.service.js';

async function productInOrg(productId, orgId) {
  const product = await prisma.products.findFirst({ where: { id: productId, organization_id: orgId } });
  if (!product) throw new AppError('Product not found.', 404);
  return product;
}

/** Products the admin works on: all of the organisation's, or a product manager's assigned ones. */
export const listProducts = catchAsync(async (req, res) => {
  const products = await prisma.products.findMany({
    where: { organization_id: req.user.organization_id, id: { in: await accessibleProductIds(req.user) } },
    select: { id: true, name: true, slug: true, website_url: true, sitemap_url: true, status: true },
    orderBy: { name: 'asc' },
  });
  res.json({ success: true, products });
});

// ── Segment profiles ──────────────────────────────────────────────────

export const listSegments = catchAsync(async (req, res) => {
  await productInOrg(req.params.productId, req.user.organization_id);
  const segments = await prisma.product_segments.findMany({
    where: { product_id: req.params.productId },
    orderBy: [{ dimension: 'asc' }, { name: 'asc' }],
  });
  res.json({ success: true, segments });
});

export const approveSegment = catchAsync(async (req, res) => {
  const segment = await prisma.product_segments.findFirst({
    where: { id: req.params.id, organization_id: req.user.organization_id },
  });
  if (!segment) throw new AppError('Segment not found.', 404);
  if (!segment.profile?.summary) throw new AppError('This segment has no generated profile yet.', 409);
  const updated = await prisma.product_segments.update({
    where: { id: segment.id },
    data: { status: 'approved', approved_by: req.user.id, approved_at: new Date() },
  });
  res.json({ success: true, segment: updated });
});

// ── Objection library ─────────────────────────────────────────────────

export const listObjections = catchAsync(async (req, res) => {
  await productInOrg(req.params.productId, req.user.organization_id);
  const { status, category, group } = req.validated || {};
  const objections = await prisma.objections.findMany({
    where: {
      product_id: req.params.productId,
      ...(status ? { status } : {}),
      ...(category ? { category } : {}),
      ...(group ? { group_key: group } : {}),
    },
    orderBy: [{ group_key: 'asc' }, { category: 'asc' }, { created_at: 'asc' }],
  });
  res.json({ success: true, objections });
});

/** Edits the text or tags of an item. An edited approved item goes back to draft for a fresh approval. */
export const updateObjection = catchAsync(async (req, res) => {
  const item = await prisma.objections.findFirst({
    where: { id: req.params.id, organization_id: req.user.organization_id },
  });
  if (!item) throw new AppError('Item not found.', 404);
  const next = { ...item, ...req.body };
  const content_hash = objectionHash(next);
  const clash = await prisma.objections.findFirst({
    where: { product_id: item.product_id, content_hash, NOT: { id: item.id } },
  });
  if (clash) throw new AppError('Another item already has this objection and response.', 409);
  const updated = await prisma.objections.update({
    where: { id: item.id },
    data: {
      ...req.body,
      content_hash,
      status: 'draft',
      approved_by: null,
      approved_at: null,
    },
  });
  res.json({ success: true, objection: updated });
});

/**
 * Approves or rejects one or more items. approved_by / approved_at record the
 * reviewer for either decision, so every decision is logged.
 */
export const reviewObjections = catchAsync(async (req, res) => {
  const { ids, decision } = req.body;
  const result = await prisma.objections.updateMany({
    where: { id: { in: ids }, organization_id: req.user.organization_id },
    data: { status: decision, approved_by: req.user.id, approved_at: new Date() },
  });
  res.json({ success: true, updated: result.count });
});
