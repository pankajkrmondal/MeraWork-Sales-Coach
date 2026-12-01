/**
 * Website ingestion and daily sync (Road-Map doc 09 step 6.5, doc 11 section 5).
 *
 * The same function does the first ingest and every nightly check:
 *   1. read the sitemap; skip excluded paths (blog, wp-admin, …)
 *   2. fetch only pages that are new or whose <lastmod> changed
 *   3. compare the cleaned text hash; unchanged text costs nothing
 *   4. store the new text and (on nightly runs) queue a content update for the
 *      SuperAdmin. Nothing is ever auto-published.
 *
 * Still to build (doc 11, section 5, steps 3–5): re-index changed pages with
 * indexSource(), classify each change with the `sync_classify` route, draft a
 * chapter for new features with `sync_new_chapter`, and flag affected lessons
 * and questions. Then send the daily summary email.
 */
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { sha256 } from '../../utils/hash.js';
import { fetchSitemapUrls, isExcluded, urlGroup } from '../ingestion/sitemap.js';
import { fetchText } from '../ingestion/fetchPage.js';
import { extractTitle, htmlToText } from '../ingestion/htmlToText.js';

const PAGE_DELAY_MS = 300; // be polite to the website

/**
 * @param {string} productId
 * @param {{ initial?: boolean }} [options] initial=true for the first ingest: no approval items are created
 */
export async function syncWebsiteSources(productId, { initial = false } = {}) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  const sitemapUrl = product.sitemap_url || config.content.sitemapUrl;
  const exclude = [...config.content.defaultExcludePaths, ...(Array.isArray(product.exclude_paths) ? product.exclude_paths : [])];

  const run = await prisma.sync_runs.create({ data: { product_id: productId } });
  const stats = { checked: 0, changed: 0, added: 0, unchangedText: 0, failed: 0 };

  try {
    const pages = (await fetchSitemapUrls(sitemapUrl)).filter((p) => !isExcluded(p.url, exclude));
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
        const html = await fetchText(page.url);
        text = htmlToText(html);
        title = extractTitle(html);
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
        await prisma.content_updates.create({
          data: {
            product_id: productId,
            source_id: source.id,
            url: page.url,
            change_type: known ? 'changed_fact' : 'new_page', // refined later by the sync_classify route
            summary: known ? `Page text changed: ${title || page.url}` : `New page: ${title || page.url}`,
          },
        });
      }
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
    }

    await prisma.sync_runs.update({
      where: { id: run.id },
      data: {
        finished_at: new Date(),
        pages_checked: stats.checked,
        pages_changed: stats.changed,
        pages_new: stats.added,
        status: 'done',
      },
    });
    logger.info('Website sync finished', { productId, initial, ...stats });
    return stats;
  } catch (err) {
    await prisma.sync_runs.update({
      where: { id: run.id },
      data: { finished_at: new Date(), status: 'failed', error: err.message.slice(0, 1000) },
    });
    throw err;
  }
}
