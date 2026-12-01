/**
 * Sitemap reading for website ingestion and the daily sync.
 * Handles sitemap indexes (WordPress: /sitemap.xml -> wp-sitemap-*.xml).
 */
import { fetchText } from './fetchPage.js';

const decode = (s) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Parses one sitemap document into child sitemaps and page URLs with lastmod dates. */
export function parseSitemapXml(xml) {
  const sitemaps = [];
  const urls = [];
  for (const block of xml.match(/<sitemap>[\s\S]*?<\/sitemap>/gi) || []) {
    const loc = block.match(/<loc>\s*([\s\S]*?)\s*<\/loc>/i);
    if (loc) sitemaps.push(decode(loc[1].trim()));
  }
  for (const block of xml.match(/<url>[\s\S]*?<\/url>/gi) || []) {
    const loc = block.match(/<loc>\s*([\s\S]*?)\s*<\/loc>/i);
    if (!loc) continue;
    const lastmod = block.match(/<lastmod>\s*([\s\S]*?)\s*<\/lastmod>/i);
    const date = lastmod ? new Date(lastmod[1].trim()) : null;
    urls.push({ url: decode(loc[1].trim()), lastModified: date && !Number.isNaN(date.getTime()) ? date : null });
  }
  return { sitemaps, urls };
}

/** Follows sitemap indexes up to `maxDepth` and returns every page URL once. */
export async function fetchSitemapUrls(sitemapUrl, { maxDepth = 3 } = {}) {
  const seen = new Set();
  const pages = new Map();
  async function walk(url, depth) {
    if (seen.has(url) || depth > maxDepth) return;
    seen.add(url);
    const { sitemaps, urls } = parseSitemapXml(await fetchText(url));
    for (const u of urls) if (!pages.has(u.url)) pages.set(u.url, u);
    for (const child of sitemaps) await walk(child, depth + 1);
  }
  await walk(sitemapUrl, 0);
  return [...pages.values()];
}

/** First path segment, used to group pages: "features", "solutions", "comparisons", or "home"/"page". */
export function urlGroup(url) {
  const { pathname } = new URL(url);
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) return 'home';
  return parts.length === 1 ? 'page' : parts[0];
}

/** True when the URL path starts with any excluded prefix (e.g. "/blog/"). */
export function isExcluded(url, excludePaths = []) {
  const { pathname } = new URL(url);
  const path = pathname.endsWith('/') ? pathname : `${pathname}/`;
  return excludePaths.some((p) => path.startsWith(p));
}
