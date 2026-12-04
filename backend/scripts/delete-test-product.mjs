// Deletes one temporary test product and everything under it. Refuses unless its name ends with "(temp)".
// Run in backend\: node scripts/delete-test-product.mjs <productId>  (test data only; real products are never deleted)
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const productId = process.argv[2];
if (!/^[0-9a-f-]{36}$/.test(productId || '')) throw new Error('Give the product id');
const db = await import(pathToFileURL(path.resolve('src/config/database.js')).href);
const prisma = db.default;

const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
if (!product.name.endsWith('(temp)')) throw new Error(`Refusing: "${product.name}" is not a temporary test product`);
const programs = (await prisma.programs.findMany({ where: { product_id: productId }, select: { id: true } })).map((p) => p.id);
const modules = (await prisma.modules.findMany({ where: { program_id: { in: programs } }, select: { id: true } })).map((m) => m.id);
const lessons = (await prisma.lessons.findMany({ where: { module_id: { in: modules } }, select: { id: true } })).map((l) => l.id);

const counts = {};
await prisma.$transaction(async (tx) => {
  counts.quiz_attempts = (await tx.quiz_attempts.deleteMany({ where: { module_id: { in: modules } } })).count;
  counts.questions = (await tx.questions.deleteMany({ where: { module_id: { in: modules } } })).count;
  counts.lesson_progress = (await tx.lesson_progress.deleteMany({ where: { lesson_id: { in: lessons } } })).count;
  counts.lesson_revisions = (await tx.lesson_revisions.deleteMany({ where: { lesson_id: { in: lessons } } })).count;
  counts.assistant_messages = (await tx.assistant_messages.deleteMany({ where: { program_id: { in: programs } } })).count;
  counts.module_chunks = (await tx.module_chunks.deleteMany({ where: { module_id: { in: modules } } })).count;
  counts.lessons = (await tx.lessons.deleteMany({ where: { module_id: { in: modules } } })).count;
  counts.modules = (await tx.modules.deleteMany({ where: { id: { in: modules } } })).count;
  counts.personas = (await tx.personas.deleteMany({ where: { program_id: { in: programs } } })).count;
  counts.enrollments = (await tx.enrollments.deleteMany({ where: { program_id: { in: programs } } })).count;
  counts.certificates = (await tx.certificates.deleteMany({ where: { program_id: { in: programs } } })).count;
  counts.rubric_dimensions = (await tx.rubric_dimensions.deleteMany({ where: { program_id: { in: programs } } })).count;
  counts.programs = (await tx.programs.deleteMany({ where: { id: { in: programs } } })).count;
  counts.content_updates = (await tx.content_updates.deleteMany({ where: { product_id: productId } })).count;
  counts.sync_runs = (await tx.sync_runs.deleteMany({ where: { product_id: productId } })).count;
  counts.kb_chunks = (await tx.kb_chunks.deleteMany({ where: { product_id: productId } })).count;
  counts.kb_sources = (await tx.kb_sources.deleteMany({ where: { product_id: productId } })).count;
  counts.objections = (await tx.objections.deleteMany({ where: { product_id: productId } })).count;
  counts.product_segments = (await tx.product_segments.deleteMany({ where: { product_id: productId } })).count;
  counts.product_assignments = (await tx.product_assignments.deleteMany({ where: { product_id: productId } })).count;
  counts.products = (await tx.products.deleteMany({ where: { id: productId } })).count;
}, { timeout: 60_000 });
console.log(JSON.stringify(counts));
await db.disconnectDatabase();
