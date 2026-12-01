// Day-1 check (doc 10, Part C): reads the website sitemap and shows which pages
// would be ingested, grouped by URL pattern. Converts a few pages to text so the
// cleaning can be inspected. No AI calls, no database.
// Usage: npm run check:sitemap [-- https://mera.work/sitemap.xml]
import config from '../src/config/index.js';
import { fetchSitemapUrls, isExcluded, urlGroup } from '../src/services/ingestion/sitemap.js';
import { fetchText } from '../src/services/ingestion/fetchPage.js';
import { extractTitle, htmlToText } from '../src/services/ingestion/htmlToText.js';
import { estimateTokens } from '../src/services/ingestion/chunker.js';

const sitemapUrl = process.argv[2] || config.content.sitemapUrl;
const exclude = config.content.defaultExcludePaths;

const pages = await fetchSitemapUrls(sitemapUrl);
const included = pages.filter((p) => !isExcluded(p.url, exclude));
const groups = {};
for (const p of included) (groups[urlGroup(p.url)] ||= []).push(p);

console.log(`\nSitemap: ${sitemapUrl}`);
console.log(`Pages found: ${pages.length}; included: ${included.length}; excluded: ${pages.length - included.length} (${exclude.join(', ')})\n`);
for (const [group, list] of Object.entries(groups).sort((a, b) => b[1].length - a[1].length)) {
  const dated = list.filter((p) => p.lastModified).length;
  console.log(`  ${group.padEnd(22)} ${String(list.length).padStart(4)} pages   (${dated} with lastmod)`);
}

// Sample one page from up to five groups
console.log('\nSample text conversion:');
let totalTokens = 0;
for (const list of Object.values(groups).slice(0, 5)) {
  const page = list[0];
  const html = await fetchText(page.url);
  const text = htmlToText(html);
  totalTokens += estimateTokens(text);
  console.log(`\n── ${extractTitle(html) || page.url}\n   ${page.url}\n   ~${estimateTokens(text)} tokens\n`);
  console.log(text.slice(0, 600).replace(/^/gm, '   '));
}
console.log(`\nAverage sample size: ~${Math.round(totalTokens / Math.min(5, Object.keys(groups).length))} tokens per page.`);
