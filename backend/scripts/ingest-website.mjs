// Initial website ingest for one product (Road-Map doc 09 steps 1.1 and 1.4).
//   1. registers the product's segment pages (prisma/data/<slug>.segments.json, if present)
//   2. reads the sitemap, fetches and cleans every included page (no approval items: initial run)
//   3. chunks and embeds each page; unchanged chunks are never re-embedded
//   4. tags chunks with their segments
// Safe to re-run: unchanged pages cost nothing. Embeddings cost well under $0.10 for MeraWork.
// Usage: npm run ingest:website [-- --product merawork] [-- --skip-fetch]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import config from '../src/config/index.js';
import { syncWebsiteSources } from '../src/services/sync/websiteSync.service.js';
import { indexSource } from '../src/services/ingestion/indexSource.service.js';
import { registerSegments, tagChunksWithSegments } from '../src/services/segments/segmentRegistry.js';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const slug = arg('product', 'merawork');
const skipFetch = args.includes('--skip-fetch');
const MAX_ERRORS_IN_A_ROW = 10; // bulk job rule (doc 09, section 8)

await connectDatabase();
const started = new Date();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  console.log(`Product: ${product.name} (${product.id}), environment: ${config.env}`);

  const segmentFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), `../prisma/data/${slug}.segments.json`);
  if (fs.existsSync(segmentFile)) {
    const r = await registerSegments(product.id, JSON.parse(fs.readFileSync(segmentFile, 'utf8')));
    console.log(`Segments: ${r.total} listed, ${r.created} new`);
  }

  if (!skipFetch) {
    console.log('Fetching pages from the sitemap (about 0.3 s per changed page)…');
    const stats = await syncWebsiteSources(product.id, { initial: true });
    console.log(`Pages: ${stats.checked} checked, ${stats.added} new, ${stats.changed} changed, ` +
      `${stats.unchangedText} unchanged text, ${stats.failed} failed`);
  }

  const sources = await prisma.kb_sources.findMany({
    where: { product_id: product.id, source_type: 'website', status: 'active' },
    select: { id: true, url: true },
    orderBy: { url: 'asc' },
  });
  let chunks = 0;
  let embedded = 0;
  let errorsInARow = 0;
  const failed = [];
  for (const [i, s] of sources.entries()) {
    try {
      const r = await indexSource(s.id);
      chunks += r.chunks;
      embedded += r.embedded;
      errorsInARow = 0;
      process.stdout.write(`\rIndexed ${i + 1}/${sources.length}`);
    } catch (err) {
      failed.push({ url: s.url, error: err.message });
      errorsInARow += 1;
      if (errorsInARow >= MAX_ERRORS_IN_A_ROW) {
        throw new Error(`Stopped after ${MAX_ERRORS_IN_A_ROW} errors in a row. Last: ${err.message}`);
      }
    }
  }
  const tagged = await tagChunksWithSegments({ productId: product.id });

  const [cost] = await prisma.$queryRawUnsafe(
    `SELECT COALESCE(SUM(cost_usd), 0)::float AS usd, COALESCE(SUM(input_tokens), 0)::int AS tokens
       FROM ai_usage_log WHERE route = 'embedding' AND created_at >= $1`,
    started,
  );
  console.log(`\nChunks: ${chunks} in ${sources.length} pages, ${embedded} newly embedded ` +
    `(~${cost.tokens} tokens, $${cost.usd.toFixed(4)}); ${tagged.updated} chunks tagged with segments`);
  if (failed.length) {
    console.log(`Failed pages (${failed.length}):`);
    for (const f of failed) console.log(`  ${f.url}: ${f.error}`);
    process.exitCode = 1;
  }
} finally {
  await disconnectDatabase();
}
