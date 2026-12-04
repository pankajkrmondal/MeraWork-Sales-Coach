/**
 * Finds a website's pages by following its links, for sites without a usable
 * sitemap (G2c). Same site only, robots.txt "Disallow" rules for all agents are
 * respected, excluded paths and files (PDF, images…) are skipped, URLs with a query
 * string or a #fragment are reduced to the plain page. Stops at maxPages.
 *
 * Every page is read once here (with the product's read mode), and the text is
 * handed to the sync, so nothing is fetched twice.
 */
import logger from '../../config/logger.js';
import { fetchText } from './fetchPage.js';
import { readPage } from './pageReader.js';
import { isExcluded } from './sitemap.js';

const SKIP_EXTENSIONS = /\.(?:pdf|jpe?g|png|gif|webp|svg|ico|bmp|tiff?|mp[34]|mov|avi|webm|wav|zip|rar|7z|gz|tar|exe|dmg|msi|apk|css|js|mjs|json|xml|rss|atom|txt|csv|xlsx?|docx?|pptx?|woff2?|ttf|eot)$/i;
const PAGE_DELAY_MS = 300; // be polite to the website

/** "https://www.Example.com/a/#x" → "https://www.example.com/a/"; null for other sites or non-pages. */
export function normalizeLink(href, baseUrl, origin) {
  if (!href) return null;
  const raw = href.trim();
  if (!raw || /^(?:mailto:|tel:|javascript:|data:|#)/i.test(raw)) return null;
  let u;
  try {
    u = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  if (sameSite(u.origin) !== sameSite(origin)) return null;
  if (SKIP_EXTENSIONS.test(u.pathname)) return null;
  u.hash = '';
  u.search = '';
  // Keep the site's own form (www or not, http or https) so stored URLs stay stable
  const site = new URL(origin);
  u.protocol = site.protocol;
  u.host = site.host;
  return u.toString();
}

function sameSite(origin) {
  return new URL(origin).hostname.toLowerCase().replace(/^www\./, '');
}

/** Same-site page links of an HTML document, in document order, without duplicates. */
export function extractLinks(html, baseUrl, origin = new URL(baseUrl).origin) {
  const out = [];
  const seen = new Set();
  // Links written inside scripts or comments are not links on the page
  html = String(html || '').replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const base = html.match(/<base[^>]+href=["']([^"']+)["']/i)?.[1];
  const resolveFrom = base ? new URL(base, baseUrl).toString() : baseUrl;
  for (const [tag] of html.matchAll(/<a\b[^>]*>/gi)) {
    if (/\brel\s*=\s*["'][^"']*nofollow/i.test(tag)) continue;
    const m = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!m) continue;
    const url = normalizeLink((m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/g, '&'), resolveFrom, origin);
    if (url && !seen.has(key(url))) {
      seen.add(key(url));
      out.push(url);
    }
  }
  return out;
}

/** "/a" and "/a/" are the same page. */
function key(url) {
  return url.replace(/\/$/, '');
}

/** Disallow path prefixes for "User-agent: *" and any "Sitemap:" lines of a robots.txt. */
export function parseRobots(text) {
  const disallow = [];
  const sitemaps = [];
  let applies = false;
  let inGroupHeader = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [field, ...rest] = line.split(':');
    const name = field.trim().toLowerCase();
    const value = rest.join(':').trim();
    if (name === 'sitemap' && value) {
      sitemaps.push(value);
      continue;
    }
    if (name === 'user-agent') {
      // Consecutive user-agent lines form one group
      if (!inGroupHeader) applies = false;
      inGroupHeader = true;
      if (value === '*') applies = true;
      continue;
    }
    inGroupHeader = false;
    if (applies && name === 'disallow' && value) disallow.push(value.replace(/\*.*$/, ''));
  }
  return { disallow: [...new Set(disallow.filter(Boolean))], sitemaps };
}

export function isDisallowed(url, disallow) {
  const { pathname } = new URL(url);
  return disallow.some((p) => pathname.startsWith(p));
}

/** robots.txt of the site; an unreachable or missing file allows everything. */
export async function loadRobots(origin) {
  try {
    return parseRobots(await fetchText(`${origin}/robots.txt`, { timeoutMs: 15_000 }));
  } catch {
    return { disallow: [], sitemaps: [] };
  }
}

/**
 * Breadth-first crawl from startUrl.
 * @returns {Promise<{ pages: { url, lastModified: null, text, title, via }[], failed: { url, error }[], truncated: boolean }>}
 */
export async function crawlSite(startUrl, { maxPages = 300, maxDepth = 5, exclude = [], mode = 'auto', robots = null } = {}) {
  const origin = new URL(startUrl).origin;
  const rules = robots || (await loadRobots(origin));
  const queue = [{ url: normalizeLink(startUrl, startUrl, origin) || startUrl, depth: 0 }];
  const queued = new Set([key(queue[0].url)]);
  const pages = [];
  const failed = [];
  let truncated = false;

  while (queue.length) {
    if (pages.length >= maxPages) {
      truncated = true;
      break;
    }
    const { url, depth } = queue.shift();
    let page;
    try {
      page = await readPage(url, { mode });
    } catch (err) {
      failed.push({ url, error: err.message.slice(0, 200) });
      continue;
    }
    // A redirect to another site (or to a page already seen) is not a page of this site
    const finalUrl = normalizeLink(page.finalUrl, page.finalUrl, origin) || null;
    const pageUrl = finalUrl && key(finalUrl) !== key(url) && !queued.has(key(finalUrl)) ? finalUrl : url;
    if (finalUrl === null) continue;
    queued.add(key(pageUrl));
    if (!isExcluded(pageUrl, exclude) && !isDisallowed(pageUrl, rules.disallow) && page.text) {
      pages.push({ url: pageUrl, lastModified: null, text: page.text, title: page.title, via: page.via });
    }
    if (depth < maxDepth) {
      for (const link of extractLinks(page.html, page.finalUrl || url, origin)) {
        if (queued.has(key(link)) || isExcluded(link, exclude) || isDisallowed(link, rules.disallow)) continue;
        queued.add(key(link));
        queue.push({ url: link, depth: depth + 1 });
      }
    }
    await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
  }
  logger.info('Crawl finished', { startUrl, pages: pages.length, failed: failed.length, truncated });
  return { pages, failed, truncated };
}
