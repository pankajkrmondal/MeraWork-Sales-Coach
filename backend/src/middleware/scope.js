/**
 * Product scope for admin routes (G1). Each admin route names what it acts on; the
 * middleware finds that item's product and checks the user may administer it:
 * organisation admins any product of their organisation, product managers only the
 * products assigned to them. Unknown items, or items of another organisation, are 404.
 * Controllers keep their own organisation checks as a second line.
 */
import prisma from '../config/database.js';
import { assertProductAccess } from '../services/users/access.service.js';
import AppError from '../utils/AppError.js';

const programProduct = { select: { program: { select: { product_id: true } } } };

/** Item kind → (id) => product id, or null when the item does not exist. */
const RESOLVERS = {
  product: async (id) => id,
  program: async (id) => (await prisma.programs.findUnique({ where: { id }, select: { product_id: true } }))?.product_id,
  module: async (id) => (await prisma.modules.findUnique({ where: { id }, ...programProduct }))?.program.product_id,
  lesson: async (id) => (await prisma.lessons.findUnique({ where: { id }, select: { module: programProduct } }))?.module.program.product_id,
  revision: async (id) => (await prisma.lesson_revisions.findUnique({
    where: { id },
    select: { lesson: { select: { module: programProduct } } },
  }))?.lesson.module.program.product_id,
  question: async (id) => (await prisma.questions.findUnique({ where: { id }, select: { module: programProduct } }))?.module.program.product_id,
  segment: async (id) => (await prisma.product_segments.findUnique({ where: { id }, select: { product_id: true } }))?.product_id,
  objection: async (id) => (await prisma.objections.findUnique({ where: { id }, select: { product_id: true } }))?.product_id,
  persona: async (id) => (await prisma.personas.findUnique({ where: { id }, ...programProduct }))?.program.product_id,
  contentUpdate: async (id) => (await prisma.content_updates.findUnique({ where: { id }, select: { product_id: true } }))?.product_id,
  certificate: async (id) => (await prisma.certificates.findUnique({ where: { id }, ...programProduct }))?.program.product_id,
  source: async (id) => (await prisma.kb_sources.findUnique({ where: { id }, select: { product_id: true } }))?.product_id,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param {keyof RESOLVERS} kind  what the route parameter names
 * @param {string} param          the route parameter holding its id (default "id")
 */
export function scopeTo(kind, param = 'id') {
  const resolve = RESOLVERS[kind];
  if (!resolve) throw new Error(`Unknown scope kind: ${kind}`);
  return async (req, res, next) => {
    try {
      const id = req.params[param];
      if (!UUID.test(String(id))) throw new AppError('Not found.', 404);
      const productId = await resolve(id);
      if (!productId) throw new AppError('Not found.', 404);
      await assertProductAccess(req.user, [productId]);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** For bulk objection review: every item in req.body.ids must be in scope (run after validate). */
export async function scopeObjectionIds(req, res, next) {
  try {
    const ids = [...new Set(req.body.ids)];
    const rows = await prisma.objections.findMany({ where: { id: { in: ids } }, select: { product_id: true } });
    if (rows.length !== ids.length) throw new AppError('Not found.', 404);
    await assertProductAccess(req.user, rows.map((r) => r.product_id));
    next();
  } catch (err) {
    next(err);
  }
}
