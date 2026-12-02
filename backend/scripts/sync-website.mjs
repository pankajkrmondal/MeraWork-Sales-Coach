// Runs the daily website sync once, inline (no Redis or worker needed): the same
// steps as the 02:00 IST job (doc 09 step 6.5). Changed and new pages are
// classified (Tier 1, about $0.001 each), new features get a draft lesson
// (Tier 3, about $0.10 each), and everything lands in Admin → Website updates.
// Nothing changes for learners until a SuperAdmin approves an item.
// Usage: npm run sync:website [-- --product merawork] [-- --no-email]
//        [-- --simulate-change <url>]  test: make the stored copy of one page
//                                      look out of date, so this run detects a change
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import config from '../src/config/index.js';
import { syncWebsiteSources } from '../src/services/sync/websiteSync.service.js';
import { assertBalanceAboveFloor } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const slug = arg('product', 'merawork');
const simulate = arg('simulate-change');

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  console.log(`Product: ${product.name}, environment: ${config.env}`);
  await assertBalanceAboveFloor(0.5);

  if (simulate) {
    const source = await prisma.kb_sources.findFirst({ where: { product_id: product.id, url: simulate } });
    if (!source?.text) throw new Error(`No stored page ${simulate}`);
    // Drop every third line and forget the date, so the real page reads as changed
    const older = source.text.split('\n').filter((_, i) => i % 3 !== 1).join('\n');
    await prisma.kb_sources.update({ where: { id: source.id }, data: { text: older, content_hash: 'simulated-change'.padEnd(64, '0'), last_modified: null } });
    console.log(`Simulated an older copy of ${simulate}.`);
  }

  const stats = await syncWebsiteSources(product.id, { initial: false, email: !args.includes('--no-email') });
  console.log(`Pages: ${stats.checked} checked, ${stats.changed} changed, ${stats.added} new, ${stats.unchangedText} unchanged text, ${stats.failed} failed.`);
  console.log(`Queued for review: ${stats.queued} changed/new, ${stats.removed} removed. AI cost $${stats.costUsd.toFixed(4)}.`);
  if (stats.email) console.log(`Summary email: ${stats.email.sent ? 'sent' : `not sent (${stats.email.reason})`}`);
  for (const id of stats.updateIds) {
    const u = await prisma.content_updates.findUnique({ where: { id } });
    const a = u.proposal?.affected;
    console.log(`- [${u.change_type}] ${u.summary}${a ? ` · lessons ${a.lessons.length}, questions ${a.questions.length}` : ''}${u.proposal?.error ? ` · ${u.proposal.error}` : ''}`);
  }
} finally {
  await disconnectDatabase();
}
