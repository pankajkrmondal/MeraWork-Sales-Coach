/**
 * Access checks that need the database (G1): product scope for product managers,
 * team scope for sales managers. The pure rules are in policy.js.
 */
import prisma from '../../config/database.js';
import { ROLES } from '../../config/roles.js';
import AppError from '../../utils/AppError.js';
import { canAccessProduct, canReviewLearner, isOrgAdmin } from './policy.js';

/** Product ids assigned to a product manager (empty for other roles, who are not limited by product). */
export async function assignedProductIds(userId) {
  const rows = await prisma.product_assignments.findMany({ where: { user_id: userId }, select: { product_id: true } });
  return rows.map((r) => r.product_id);
}

/** Admin for this product: organisation admins of its organisation, or a product manager assigned to it. */
export function isProductAdmin(user, product) {
  return canAccessProduct(user, product);
}

/**
 * Throws 404 unless every product exists in the user's organisation, and 403 when a
 * product manager is not assigned to one of them.
 */
export async function assertProductAccess(user, productIds) {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (!ids.length) throw new AppError('Not found.', 404);
  const products = await prisma.products.findMany({ where: { id: { in: ids } }, select: { id: true, organization_id: true } });
  if (products.length !== ids.length || products.some((p) => p.organization_id !== user.organization_id)) {
    throw new AppError('Not found.', 404);
  }
  if (!products.every((p) => canAccessProduct(user, p))) {
    throw new AppError('This product is not assigned to you.', 403);
  }
  return products;
}

/** Products the user may administer, for lists and filters. */
export async function accessibleProductIds(user) {
  if (isOrgAdmin(user)) {
    const rows = await prisma.products.findMany({ where: { organization_id: user.organization_id }, select: { id: true } });
    return rows.map((r) => r.id);
  }
  if (user.role === ROLES.PRODUCT_MANAGER) return user.productIds || assignedProductIds(user.id);
  return [];
}

/** Teams the user manages (sales managers), or every team of the organisation (organisation admins, product managers). */
export async function visibleTeams(user) {
  const where = user.role === ROLES.SALES_MANAGER
    ? { organization_id: user.organization_id, members: { some: { user_id: user.id, role: 'manager' } } }
    : { organization_id: user.organization_id };
  return prisma.teams.findMany({ where, select: { id: true, name: true }, orderBy: { name: 'asc' } });
}

/** Members of the given teams (or of every team a sales manager manages). */
export async function teamMemberIds(teamIds) {
  if (!teamIds.length) return [];
  const rows = await prisma.team_members.findMany({ where: { team_id: { in: teamIds }, role: 'member' }, select: { user_id: true } });
  return [...new Set(rows.map((r) => r.user_id))];
}

/** Learners a sales manager may review: members of the teams they manage. */
export async function managedUserIds(user) {
  if (user.role !== ROLES.SALES_MANAGER) return [];
  const teams = await visibleTeams(user);
  return teamMemberIds(teams.map((t) => t.id));
}

/** Throws 404 unless the reviewer may read this learner's work on this product (see policy.canReviewLearner). */
export async function assertCanReviewLearner(user, { learnerId, learnerOrgId, productId }) {
  if (learnerOrgId !== user.organization_id) throw new AppError('Not found.', 404);
  const managed = user.role === ROLES.SALES_MANAGER && learnerId !== user.id ? await managedUserIds(user) : [];
  if (!canReviewLearner(user, { learnerId, productId, managedUserIds: managed })) throw new AppError('Not found.', 404);
}
