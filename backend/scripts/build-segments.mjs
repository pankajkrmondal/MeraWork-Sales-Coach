// Segment profiles from the solution pages (Road-Map doc 09 step 1.10, doc 11 section 4).
// One Tier 3 call per registered segment (19 for MeraWork, about $1). Results are
// drafts until a SuperAdmin approves them. Re-runs are free for unchanged pages
// (input-hash cache), and approved profiles of unchanged pages are skipped.
// Run `npm run ingest:website` first.
// Usage: npm run build:segments [-- --product merawork] [-- --only "CIO/CTO"] [-- --force]
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { buildSegmentProfile } from '../src/services/segments/segmentProfile.service.js';
import { assertBalanceAboveFloor, runPool } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const slug = arg('product', 'merawork');
const only = arg('only', null);
const force = args.includes('--force');

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  const segments = await prisma.product_segments.findMany({
    where: { product_id: product.id, source_url: { not: null }, ...(only ? { name: only } : {}) },
    orderBy: [{ dimension: 'asc' }, { name: 'asc' }],
  });
  if (!segments.length) throw new Error('No registered segments. Run npm run ingest:website first.');

  const sources = new Map(
    (await prisma.kb_sources.findMany({ where: { product_id: product.id, url: { in: segments.map((s) => s.source_url) } } }))
      .map((s) => [s.url, s]),
  );
  const missing = segments.filter((s) => !sources.get(s.source_url)?.text);
  if (missing.length) throw new Error(`Pages not ingested: ${missing.map((s) => s.source_url).join(', ')}`);

  const credit = await assertBalanceAboveFloor(0.1 * segments.length);
  console.log(`${segments.length} segment(s); OpenRouter credit $${credit === Infinity ? '∞' : credit.toFixed(2)}\n`);

  let total = 0;
  const { failures } = await runPool(
    segments,
    (s) => buildSegmentProfile({ sourceId: sources.get(s.source_url).id, dimension: s.dimension, segmentName: s.name, force }),
    {
      concurrency: 3,
      onDone: ({ item, value, error }) => {
        if (error) return console.log(`❌ ${item.dimension}/${item.name}: ${error.message}`);
        total += value.costUsd;
        const p = value.segment.profile;
        const note = value.skipped ? 'approved, unchanged: skipped' : value.cached ? 'from cache' : `$${value.costUsd.toFixed(4)}`;
        console.log(`✅ ${item.dimension}/${item.name}: ${p.pains?.length ?? 0} pains, ${p.objections?.length ?? 0} objections, ` +
          `${p.faqs?.length ?? 0} FAQs, ${p.proof_points?.length ?? 0} proof points (${note})`);
      },
    },
  );
  console.log(`\nDone: ${segments.length - failures.length}/${segments.length} built, $${total.toFixed(4)} spent.`);
  if (failures.length) process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
