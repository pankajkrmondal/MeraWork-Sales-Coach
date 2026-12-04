// Course outline (Road-Map doc 09 step 2.1): one Tier 3 call, about $0.30.
// Stores draft modules with planned lessons for SuperAdmin review in
// Admin → Course. Refuses if any module is already approved or published.
// Run after `npm run build:segments` and `npm run build:objections`.
// Usage: npm run build:outline [-- --product merawork]
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { generateCourseOutline } from '../src/services/course/outline.service.js';
import { assertBalanceAboveFloor } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const i = args.indexOf('--product');
const slug = i >= 0 ? args[i + 1] : 'merawork';

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  const program = await prisma.programs.findFirstOrThrow({ where: { product_id: product.id, type: 'sales' } });
  await assertBalanceAboveFloor(1);
  console.log(`Generating the outline for "${program.name}" (one Tier 3 call, may take 1–3 minutes)…`);

  const r = await generateCourseOutline({ programId: program.id });
  console.log(`\n${r.modules} modules, ${r.lessons} lessons, from ${r.inventoryPages} pages ` +
    `(${r.cached ? 'from cache' : `$${r.costUsd.toFixed(4)}`})\n`);

  const modules = await prisma.modules.findMany({
    where: { program_id: program.id },
    include: { lessons: { orderBy: { sort_order: 'asc' } } },
    orderBy: { sort_order: 'asc' },
  });
  for (const m of modules) {
    console.log(`${String(m.sort_order).padStart(2)}. ${m.title} [${m.kind}] — ${m.outline.concepts.length} concepts`);
    for (const l of m.lessons) {
      const plan = l.plan || {};
      console.log(`     ${l.sort_order}. ${l.title} (${plan.source_urls.length} pages` +
        `${plan.objection_categories.length ? `; objections: ${plan.objection_categories.join(', ')}` : ''})`);
    }
  }
  if (r.warnings.length) {
    console.log('\nWarnings for the reviewer:');
    for (const w of r.warnings) console.log(`  - ${w}`);
  }
} finally {
  await disconnectDatabase();
}
