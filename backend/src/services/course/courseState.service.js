/**
 * Course approval and publishing (Road-Map doc 09 steps 2.2 and 2.4).
 *  - approveOutline: draft modules → outline_approved; maps chunks to modules
 *  - mapModuleChunks: module_chunks = current chunks of the module's lesson pages
 *  - publishModule: all lessons approved → module published, its chunks published
 * The approver and time are stored at each step.
 */
import prisma from '../../config/database.js';
import AppError from '../../utils/AppError.js';
import { mentionsDiscountAmount } from '../../utils/contentGuards.js';

/** Replaces the module's chunk mapping with the live chunks of its lessons' pages. */
export async function mapModuleChunks(moduleId) {
  const module = await prisma.modules.findUniqueOrThrow({
    where: { id: moduleId },
    include: { lessons: true, program: true },
  });
  const urls = [...new Set(module.lessons.flatMap((l) => l.plan?.source_urls || []))];
  await prisma.module_chunks.deleteMany({ where: { module_id: moduleId } });
  if (!urls.length) return { chunks: 0 };
  const inserted = await prisma.$executeRawUnsafe(
    `INSERT INTO module_chunks (module_id, chunk_id)
     SELECT $1::uuid, c.id
       FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id
      WHERE s.product_id = $2::uuid AND s.url = ANY($3::text[]) AND c.status <> 'superseded'
     ON CONFLICT DO NOTHING`,
    moduleId,
    module.program.product_id,
    urls,
  );
  return { chunks: inserted };
}

/** Approves every draft module of the program's outline in one step. */
export async function approveOutline({ programId, userId }) {
  const drafts = await prisma.modules.findMany({
    where: { program_id: programId, status: 'draft' },
    include: { _count: { select: { lessons: true } } },
  });
  if (!drafts.length) throw new AppError('There is no draft outline to approve.', 409);
  const empty = drafts.filter((m) => m._count.lessons === 0);
  if (empty.length) throw new AppError(`These modules have no lessons: ${empty.map((m) => m.title).join(', ')}`, 409);

  await prisma.modules.updateMany({
    where: { id: { in: drafts.map((m) => m.id) } },
    data: { status: 'outline_approved', approved_by: userId, approved_at: new Date() },
  });
  let chunks = 0;
  for (const m of drafts) chunks += (await mapModuleChunks(m.id)).chunks;
  return { modules: drafts.length, chunks };
}

/** Approves one written lesson. Refuses unwritten lessons and any discount mention. */
export async function approveLesson({ lessonId, userId }) {
  const lesson = await prisma.lessons.findUniqueOrThrow({ where: { id: lessonId }, include: { module: true } });
  if (!lesson.content_md.trim()) throw new AppError('This lesson has not been written yet.', 409);
  // Advice such as "never offer discounts" is fine; a discount amount is not (doc 13, pricing decision)
  if (mentionsDiscountAmount(`${lesson.content_md}\n${(lesson.key_points || []).join('\n')}`)) {
    throw new AppError('The lesson states a discount amount. Remove it before approving: only the public price list may be taught.', 409);
  }
  return prisma.lessons.update({
    where: { id: lesson.id },
    data: { status: 'approved', approved_by: userId, approved_at: new Date() },
  });
}

/** Publishes a module whose lessons are all approved, and publishes its source chunks. */
export async function publishModule({ moduleId, userId }) {
  const module = await prisma.modules.findUniqueOrThrow({ where: { id: moduleId }, include: { lessons: true } });
  if (module.status !== 'outline_approved') throw new AppError(`A module in status "${module.status}" cannot be published.`, 409);
  const pending = module.lessons.filter((l) => l.status !== 'approved');
  if (!module.lessons.length || pending.length) {
    throw new AppError(`Approve every lesson first. Waiting: ${pending.map((l) => l.title).join(', ') || 'no lessons'}`, 409);
  }

  const chunks = await publishModuleChunks(moduleId);
  await prisma.modules.update({
    where: { id: moduleId },
    data: { status: 'published', published_by: userId, published_at: new Date() },
  });
  return { lessons: module.lessons.length, chunksPublished: chunks };
}

/** Re-maps the module's chunks and publishes any still in draft (the Assistant searches published chunks only). */
export async function publishModuleChunks(moduleId) {
  await mapModuleChunks(moduleId);
  return prisma.$executeRawUnsafe(
    `UPDATE kb_chunks SET status = 'published'
      WHERE status = 'draft' AND id IN (SELECT chunk_id FROM module_chunks WHERE module_id = $1::uuid)`,
    moduleId,
  );
}
