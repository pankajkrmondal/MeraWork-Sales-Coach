// Objection and FAQ library v1 (Road-Map doc 09 step 1.10). One Tier 3 call per
// group in prisma/data/<slug>.objection-groups.json, plus one per segment
// dimension (about $1 in total for MeraWork). Items are drafts until a
// SuperAdmin approves them. Re-runs of unchanged groups are free (input-hash cache).
// Run `npm run ingest:website` and `npm run build:segments` first.
// Usage: npm run build:objections [-- --product merawork] [-- --only trust]
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { buildObjectionGroup } from '../src/services/objections/objectionLibrary.service.js';
import { objectionGroupsFor } from '../src/services/products/onboarding.service.js';
import { loadProductData } from '../src/services/products/productData.js';
import { assertBalanceAboveFloor, runPool } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const slug = arg('product', 'merawork');
const only = arg('only', null);

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  // Saved in Admin → Products, else prisma/data/<slug>.objection-groups.json and .product.json (G2)
  const config = loadProductData(product, 'objection-groups', null);
  const facts = loadProductData(product, 'product', {}) || {};

  const dimensions = (await prisma.product_segments.groupBy({ by: ['dimension'], where: { product_id: product.id } }))
    .map((d) => d.dimension);
  const groups = objectionGroupsFor(config, dimensions).filter((g) => !only || g.key === only);
  if (!groups.length) throw new Error(`No group matches --only ${only}`);

  const credit = await assertBalanceAboveFloor(0.3 * groups.length);
  console.log(`${groups.length} group(s); OpenRouter credit $${credit === Infinity ? '∞' : credit.toFixed(2)}\n`);

  let total = 0;
  const { failures } = await runPool(
    groups,
    (group) => buildObjectionGroup({ productId: product.id, group, pricingRule: facts.pricing_rule || 'the prices stated in the material.' }),
    {
      concurrency: 3,
      onDone: ({ item, value, error }) => {
        if (error) return console.log(`❌ ${item.key}: ${error.message}`);
        total += value.costUsd;
        const dropped = value.dropped.length ? `, ${value.dropped.length} dropped (${value.dropped.map((d) => d.reason).join('; ')})` : '';
        console.log(`✅ ${item.key}: ${value.kept} items from ${value.sources} source(s)${dropped} ` +
          `(${value.cached ? 'from cache' : `$${value.costUsd.toFixed(4)}`})`);
      },
    },
  );

  const counts = await prisma.objections.groupBy({ by: ['category'], where: { product_id: product.id }, _count: { _all: true } });
  console.log(`\nLibrary: ${counts.map((c) => `${c.category} ${c._count._all}`).join(', ')}`);
  console.log(`Done: ${groups.length - failures.length}/${groups.length} groups, $${total.toFixed(4)} spent.`);
  if (failures.length) process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
