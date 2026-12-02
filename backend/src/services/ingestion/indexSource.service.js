import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { embedTexts } from '../../ai/embeddings.js';
import { sha256 } from '../../utils/hash.js';
import { chunkText } from './chunker.js';
import { insertChunk, supersedeSourceChunks } from './kbStore.js';
import { tagChunksWithSegments } from '../segments/segmentRegistry.js';

/**
 * Chunks and embeds one source's text into kb_chunks (Road-Map doc 09, step 1.4).
 *
 * - Only chunks whose content is new to the product are embedded, so re-indexing
 *   an unchanged or slightly changed page costs little or nothing.
 * - Chunks whose text is no longer on the page are marked superseded, never
 *   deleted; chunks still on the page keep their status (published stays
 *   published), and earlier superseded chunks whose text came back return as draft.
 * - New chunks start as "draft" and become "published" when content is approved.
 */

/** The chunk texts and hashes indexSource would store for a page (page title on every chunk). */
export function pageChunks(text, title) {
  // The page title goes on every chunk, so a chunk such as "Choose Mera Work if…"
  // still says which page (and which competitor or segment) it came from
  const chunks = chunkText(text).map((c) => (title ? `${title}\n\n${c}` : c));
  return { chunks, hashes: chunks.map((c) => sha256(c)) };
}

export async function indexSource(sourceId) {
  const source = await prisma.kb_sources.findUnique({ where: { id: sourceId } });
  if (!source?.text) {
    logger.warn('indexSource: source has no text', { sourceId });
    return { chunks: 0, embedded: 0, supersededIds: [] };
  }

  const { chunks, hashes } = pageChunks(source.text, source.title);

  const existing = await prisma.$queryRawUnsafe(
    `SELECT content_hash FROM kb_chunks WHERE product_id = $1::uuid AND content_hash = ANY($2::text[])`,
    source.product_id,
    hashes,
  );
  const known = new Set(existing.map((r) => r.content_hash.trim()));
  const fresh = chunks.map((content, i) => ({ content, i })).filter((c) => !known.has(hashes[c.i]));

  const supersededIds = await supersedeSourceChunks(source.id, hashes);

  const vectors = await embedTexts(fresh.map((c) => c.content), 'RETRIEVAL_DOCUMENT');
  for (let k = 0; k < fresh.length; k += 1) {
    await insertChunk({
      organizationId: source.organization_id,
      productId: source.product_id,
      sourceId: source.id,
      sourceType: source.source_type,
      content: fresh[k].content,
      metadata: { url: source.url, title: source.title, url_group: source.url_group, chunk_index: fresh[k].i },
      embedding: vectors[k],
      embeddingModel: config.ai.gemini.embeddingModel,
    });
  }

  // Earlier superseded chunks of this source whose text is back on the page: draft again
  await prisma.$executeRawUnsafe(
    `UPDATE kb_chunks SET status = 'draft'
     WHERE source_id = $1::uuid AND status = 'superseded' AND content_hash = ANY($2::text[])`,
    source.id,
    hashes,
  );

  await tagChunksWithSegments({ productId: source.product_id, sourceId: source.id });

  logger.info('Indexed source', { url: source.url, chunks: chunks.length, embedded: fresh.length, superseded: supersededIds.length });
  return { chunks: chunks.length, embedded: fresh.length, supersededIds };
}
