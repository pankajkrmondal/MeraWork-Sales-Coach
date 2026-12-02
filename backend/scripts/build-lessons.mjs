// Lesson writing (Road-Map doc 09 step 2.3): one Tier 3 call per lesson, about
// $0.05–0.15 each. Only modules whose outline is approved are written; approved
// lessons are skipped. Drafts are reviewed in Admin → Course.
// Note the daily AI cap (SC_AI_DAILY_CAP_USD): a full course is about $4–8, so
// it may take two days, or a temporary cap increase. Re-runs resume where they stopped.
// Usage: npm run build:lessons [-- --product merawork] [-- --module 3] [-- --dry-run]
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { writeLesson, writeModuleLessons } from '../src/services/course/lesson.service.js';
import { mapModuleChunks } from '../src/services/course/courseState.service.js';
import { assertBalanceAboveFloor } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const slug = arg('product', 'merawork');
const only = arg('module', null);
const dryRun = args.includes('--dry-run');

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  const program = await prisma.programs.findFirstOrThrow({ where: { product_id: product.id, type: 'sales' } });

  // --dry-run: builds every lesson prompt of the outline (any status) and estimates the cost; no AI calls
  if (dryRun) {
    const lessons = await prisma.lessons.findMany({
      where: { module: { program_id: program.id, ...(only ? { sort_order: Number(only) } : {}) }, status: { not: 'approved' } },
      include: { module: true },
      orderBy: [{ module: { sort_order: 'asc' } }, { sort_order: 'asc' }],
    });
    let input = 0;
    for (const l of lessons) {
      const r = await writeLesson({ lessonId: l.id, dryRun: true });
      input += r.inputTokens;
      console.log(`${String(l.module.sort_order).padStart(2)}.${l.sort_order} ${l.title.padEnd(42)} ~${r.inputTokens} tokens in (${r.pages} pages, ${r.objections} objections)`);
    }
    const output = lessons.length * 1800; // ~700 words of Markdown plus key points, as JSON
    const usd = (input * 4 + output * 20) / 1e6; // Tier 3 list prices per 1M tokens
    console.log(`\n${lessons.length} lessons: ~${input} input + ~${output} output tokens ≈ $${usd.toFixed(2)} without prompt caching.`);
    process.exit(0);
  }
  const modules = await prisma.modules.findMany({
    where: { program_id: program.id, status: 'outline_approved', ...(only ? { sort_order: Number(only) } : {}) },
    include: { _count: { select: { lessons: { where: { status: { not: 'approved' } } } } } },
    orderBy: { sort_order: 'asc' },
  });
  if (!modules.length) throw new Error('No module with an approved outline to write. Approve the outline in Admin → Course first.');
  const toWrite = modules.reduce((n, m) => n + m._count.lessons, 0);
  await assertBalanceAboveFloor(0.15 * toWrite);
  console.log(`${toWrite} lesson(s) to write in ${modules.length} module(s)\n`);

  let total = 0;
  let failed = 0;
  for (const m of modules) {
    console.log(`${m.sort_order}. ${m.title}`);
    const r = await writeModuleLessons({
      moduleId: m.id,
      onLesson: ({ lesson, result, error }) => {
        if (error) return console.log(`   ❌ ${lesson.title}: ${error.message}`);
        const note = result.skipped ? 'approved: skipped' : result.cached ? 'from cache' : `$${result.costUsd.toFixed(4)}`;
        console.log(`   ✅ ${lesson.title} (${note})${result.warnings.length ? ` ⚠ ${result.warnings.join(' ')}` : ''}`);
      },
    });
    await mapModuleChunks(m.id);
    total += r.costUsd;
    failed += r.failures.length;
    if (r.failures.some((f) => /spending limit/.test(f.error))) {
      console.log('\nDaily AI cap reached. Run again tomorrow (or raise SC_AI_DAILY_CAP_USD); finished lessons are kept.');
      break;
    }
  }
  console.log(`\nDone: $${total.toFixed(4)} spent, ${failed} failed.`);
  if (failed) process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
