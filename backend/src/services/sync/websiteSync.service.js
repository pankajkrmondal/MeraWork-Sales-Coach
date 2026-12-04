/**
 * Website ingestion and daily sync (Road-Map doc 09 step 6.5, doc 11 section 5).
 *
 * The same function does the first ingest and every nightly check:
 *   1. read the sitemap; skip excluded paths (blog, wp-admin, …)
 *   2. fetch only pages that are new or whose <lastmod> changed
 *   3. compare the cleaned text hash; unchanged text costs nothing
 *   4. store the new text and (on nightly runs) queue one approval item per new
 *      or changed page, classified, with affected lessons and questions and, for
 *      a new feature, a draft lesson (syncChanges.service.js); pages that left
 *      the sitemap are queued as removed
 *   5. email the SuperAdmins a summary when there is something to review
 * Nothing is ever auto-published: chunks change only when an item is approved.
 */
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { sha256 } from '../../utils/hash.js';
import { fetchSitemapUrls, isExcluded, urlGroup } from '../ingestion/sitemap.js';
import { readPage } from '../ingestion/pageReader.js';
import { crawlSite } from '../ingestion/crawler.js';
import { closeBrowser } from '../ingestion/browserFetch.js';
import { queuePageChange, queueRemovedPages, sendSyncSummary } from './syncChanges.service.js';

const PAGE_DELAY_MS = 300; // be polite to the website
// A sitemap that suddenly lists far fewer pages is more likely broken than pruned
const MIN_SITEMAP_SHARE_FOR_REMOVALS = 0.8;

/**
 * @param {string} productId
 * @param {{ initial?: boolean, email?: boolean }} [options]
 *   initial=true for the first ingest: no approval items are created
 *   email=false skips the summary email (manual runs and tests)
 */
export async function syncWebsiteSources(productId, { initial = false, email = true } = {}) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  const program = await prisma.programs.findFirst({ where: { product_id: productId, type: 'sales' } });
  // G2: no fallback to the MeraWork sitemap, or a new product would ingest MeraWork's pages.
  // G2c: without a usable sitemap the website is crawled from its home page.
  if (!product.sitemap_url && !product.website_url) throw new Error(`${product.name} has no website or sitemap. Add one in Admin → Products.`);
  const site = websiteSettings(product);
  const exclude = [...config.content.defaultExcludePaths, ...(Array.isArray(product.exclude_paths) ? product.exclude_paths : [])];

  const run = await prisma.sync_runs.create({ data: { product_id: productId } });
  const stats = { checked: 0, changed: 0, added: 0, unchangedText: 0, failed: 0, queued: 0, removed: 0, browser: 0, discovery: null, truncated: false };
  const updates = [];
  let costUsd = 0;

  try {
    const listed = await discoverPages(product, { exclude, site, stats });
    const pages = listed.filter((p) => !isExcluded(p.url, exclude));
    const existing = new Map(
      (await prisma.kb_sources.findMany({ where: { product_id: productId, source_type: 'website' } })).map((s) => [s.url, s]),
    );

    for (const page of pages) {
      stats.checked += 1;
      const known = existing.get(page.url);
      const dateUnchanged =
        known?.last_modified && page.lastModified && known.last_modified.getTime() === page.lastModified.getTime();
      if (known && dateUnchanged) continue;

      let text;
      let title;
      try {
        // Crawled pages arrive already read; sitemap pages are read now
        const read = page.text !== undefined ? page : await readPage(page.url, { mode: site.fetch_mode });
        if (read.finalUrl && siteHost(read.finalUrl) !== siteHost(page.url)) throw new Error(`redirects to another site (${read.finalUrl})`);
        text = read.text;
        title = read.title;
        if (read.via === 'browser') stats.browser += 1;
      } catch (err) {
        stats.failed += 1;
        logger.warn('Sync: page fetch failed', { url: page.url, error: err.message });
        continue;
      }
      const hash = sha256(text);

      if (known && known.content_hash === hash) {
        stats.unchangedText += 1;
        await prisma.kb_sources.update({ where: { id: known.id }, data: { last_modified: page.lastModified, fetched_at: new Date() } });
        continue;
      }

      const data = {
        organization_id: product.organization_id,
        product_id: productId,
        source_type: 'website',
        url: page.url,
        title,
        url_group: urlGroup(page.url),
        last_modified: page.lastModified,
        content_hash: hash,
        text,
        status: 'active',
        fetched_at: new Date(),
      };
      const source = known
        ? await prisma.kb_sources.update({ where: { id: known.id }, data })
        : await prisma.kb_sources.create({ data });

      if (known) stats.changed += 1;
      else stats.added += 1;

      if (!initial) {
        try {
          const update = await queuePageChange({ product, program, source, oldText: known?.text || '', isNew: !known });
          updates.push(update);
          costUsd += Number(update.proposal?.cost_usd || 0);
          stats.queued += 1;
        } catch (err) {
          logger.error('Sync: could not queue the change', { url: page.url, error: err.message });
        }
      }
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
    }

    if (!initial) {
      const known = [...existing.values()].filter((s) => s.status === 'active').length;
      if (stats.truncated) {
        logger.warn('Sync: crawl stopped at the page limit; removals not queued', { maxPages: site.max_pages });
      } else if (known && pages.length >= known * MIN_SITEMAP_SHARE_FOR_REMOVALS) {
        const removed = await queueRemovedPages(product, listed.map((p) => p.url));
        stats.removed = removed.length;
        updates.push(...removed);
      } else if (known) {
        logger.warn('Sync: sitemap lists far fewer pages than before; removals not queued', { sitemap: pages.length, known });
      }
    }

    await prisma.sync_runs.update({
      where: { id: run.id },
      data: {
        finished_at: new Date(),
        pages_checked: stats.checked,
        pages_changed: stats.changed,
        pages_new: stats.added,
        cost_usd: costUsd,
        status: 'done',
      },
    });
    if (!initial && email) {
      try {
        stats.email = await sendSyncSummary({ product, stats, updates });
      } catch (err) {
        logger.error('Sync: summary email failed', { error: err.message });
      }
    }
    logger.info('Website sync finished', { productId, initial, ...stats, costUsd });
    return { ...stats, costUsd, updateIds: updates.map((u) => u.id) };
  } catch (err) {
    await prisma.sync_runs.update({
      where: { id: run.id },
      data: { finished_at: new Date(), status: 'failed', error: err.message.slice(0, 1000) },
    });
    throw err;
  } finally {
    await closeBrowser();
  }
}

function siteHost(url) {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
}

/**
 * Website reading settings (Admin → Products → Website and documents), with defaults.
 * Without a saved mode a product reads page source only, as before G2c, so MeraWork
 * stays exactly as it was (its /interactive-demo/ page renders invented sample data in
 * a browser). New products are created with "auto" (productAdmin.service.js).
 */
export function websiteSettings(product) {
  const saved = product.settings?.website || {};
  return {
    fetch_mode: ['auto', 'http', 'browser'].includes(saved.fetch_mode) ? saved.fetch_mode : 'http',
    max_pages: Number.isInteger(saved.max_pages) ? Math.min(Math.max(saved.max_pages, 1), 2000) : 300,
  };
}

/**
 * Page list for a sync: the sitemap when it lists pages, else a crawl from the
 * website address (a missing or broken sitemap falls back to the crawl).
 */
async function discoverPages(product, { exclude, site, stats }) {
  if (product.sitemap_url) {
    try {
      const listed = await fetchSitemapUrls(product.sitemap_url);
      if (listed.length || !product.website_url) {
        stats.discovery = 'sitemap';
        return listed;
      }
      logger.warn('Sync: the sitemap lists no pages; crawling the website instead', { sitemap: product.sitemap_url });
    } catch (err) {
      if (!product.website_url) throw err;
      logger.warn('Sync: sitemap not readable; crawling the website instead', { sitemap: product.sitemap_url, error: err.message });
    }
  }
  const crawl = await crawlSite(product.website_url, { maxPages: site.max_pages, exclude, mode: site.fetch_mode });
  stats.discovery = 'crawl';
  stats.truncated = crawl.truncated;
  stats.failed += crawl.failed.length;
  if (!crawl.pages.length) {
    const reason = crawl.failed[0] ? ` (${crawl.failed[0].error})` : '';
    throw new Error(`No readable pages found on ${product.website_url}${reason}.`);
  }
  return crawl.pages;
}
