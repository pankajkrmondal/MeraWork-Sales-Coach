// Search check for the knowledge base (Road-Map doc 09 step 1.4, "done when":
// rank-fusion search returns sensible results for 10 test queries).
// Searches draft and published chunks, because nothing is approved yet.
// Usage: npm run search:kb                      runs the 10 standard queries
//        npm run search:kb -- "your question"   runs one query
//        add --segment industry:finance to filter by segment
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { embedTexts } from '../src/ai/embeddings.js';
import { hybridSearch } from '../src/services/ingestion/kbStore.js';

const STANDARD_QUERIES = [
  'How much does it cost per user per month?',
  'Does it log keystrokes or read what employees type?',
  'Where is our data hosted, can we use on premise?',
  'We already use Hubstaff, why switch?',
  'How does Time Doctor compare on price?',
  'Is ActivTrak better for productivity insights?',
  'Can it track time for billing clients on projects?',
  'Does the agent work on Linux and over VPN?',
  'How do we stay compliant with privacy laws when monitoring employees?',
  'Results a BPO or support company got after rollout',
];

const args = process.argv.slice(2);
const segIdx = args.indexOf('--segment');
const segments = segIdx >= 0 ? [args[segIdx + 1]] : null;
const free = args.filter((a, i) => !a.startsWith('--') && !(segIdx >= 0 && i === segIdx + 1));
const queries = free.length ? free : STANDARD_QUERIES;

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug: 'merawork' } });
  const vectors = await embedTexts(queries, 'RETRIEVAL_QUERY');
  for (const [i, query] of queries.entries()) {
    const rows = await hybridSearch({
      productId: product.id, query, queryVector: vectors[i], limit: 3, statuses: ['draft', 'published'], segments,
    });
    console.log(`\nQ${i + 1}. ${query}`);
    for (const r of rows) {
      const snippet = r.content.split('\n').slice(2).join(' ').replace(/\s+/g, ' ').slice(0, 140);
      console.log(`   ${Number(r.score).toFixed(4)}  ${r.metadata.url}\n           ${snippet}…`);
    }
  }
} finally {
  await disconnectDatabase();
}
