// Personas (Road-Map doc 09 step 5.1): builds the decided buyers in
// prisma/data/<product>.personas.json as drafts (Tier 3, route persona_card).
// The 3 certification buyers of doc 10 B11 plus listed practice buyers.
// A SuperAdmin approves them in Admin → Personas. A preset that already has a
// persona (draft or approved) is skipped unless --force builds a fresh variant.
// Usage: npm run build:personas [-- --product merawork] [-- --only cert-ceo-smb] [-- --dry-run] [-- --force]
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { buildPersona, combinationHash } from '../src/services/roleplay/persona.service.js';
import { loadProductData } from '../src/services/products/productData.js';
import { assertBalanceAboveFloor } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const slug = arg('product') || 'merawork';
const only = arg('only');
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const EST_PER_PERSONA = 0.09; // ~9k tokens in, ~2.5k out on Tier 3

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  // Saved in Admin → Products, else prisma/data/<slug>.personas.json (G2)
  const presets = (loadProductData(product, 'personas', []) || []).filter((p) => !only || p.key === only);
  if (!presets.length) throw new Error(`No persona presets for ${slug}${only ? ` matching ${only}` : ''}.`);
  const program = await prisma.programs.findFirstOrThrow({ where: { product_id: product.id, type: 'sales' } });

  const todo = [];
  for (const p of presets) {
    const hash = combinationHash(program.id, p);
    const existing = await prisma.personas.findFirst({
      where: { program_id: program.id, combination_hash: hash, is_certification: !!p.is_certification, status: { in: ['draft', 'approved'] } },
    });
    if (existing && !force) console.log(`- ${p.key}: exists (${existing.status}, ${existing.name}): skipped`);
    else todo.push(p);
  }
  console.log(`${todo.length} persona(s) to build, about $${(todo.length * EST_PER_PERSONA).toFixed(2)}.`);
  if (dryRun || !todo.length) process.exit(0);

  await assertBalanceAboveFloor(todo.length * EST_PER_PERSONA);
  let total = 0;
  for (const p of todo) {
    try {
      const { persona, costUsd } = await buildPersona({
        programId: program.id,
        spec: p,
        kind: 'admin',
        isCertification: !!p.is_certification,
        note: force ? `Fresh variant ${new Date().toISOString().slice(0, 10)}` : null,
      });
      total += costUsd;
      const objections = persona.card.hidden_objections.map((o) => o.library?.category).join(', ');
      console.log(`✔ ${p.key}: ${persona.name}, ${persona.card.title} at ${persona.card.company.name} — objections: ${objections} ($${costUsd.toFixed(4)})`);
    } catch (err) {
      console.log(`❌ ${p.key}: ${err.message}`);
      process.exitCode = 1;
      if (/spending limit|paused for today/i.test(err.message)) break;
    }
  }
  console.log(`\nDone: $${total.toFixed(4)} spent. Approve the drafts in Admin → Personas.`);
} finally {
  await disconnectDatabase();
}
