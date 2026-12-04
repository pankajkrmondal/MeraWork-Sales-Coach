/**
 * Segment registry (doc 11, section 4): which website page describes which
 * buyer segment, and the segment tags on knowledge chunks.
 *
 * Segments are registered from a per-product list (for MeraWork the 19 solution
 * pages) before their profiles are generated, so chunks can be tagged with
 * "industry:it-and-software" and similar, and retrieval can filter by segment.
 */
import prisma from '../../config/database.js';

export const SEGMENT_DIMENSIONS = Object.freeze(['need', 'team', 'industry', 'role', 'size', 'custom']);

/** "industry", "IT and Software" -> "industry:it-and-software" */
export function segmentTag(dimension, name) {
  const slug = name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${dimension}:${slug}`;
}

/**
 * Creates the segment rows that do not exist yet. Existing rows (and their
 * profiles and approvals) are left alone, apart from a changed source URL.
 * @param {string} productId
 * @param {{ dimension: string, name: string, url: string }[]} segments
 */
export async function registerSegments(productId, segments) {
  const product = await prisma.products.findUniqueOrThrow({ where: { id: productId } });
  let created = 0;
  for (const s of segments) {
    if (!SEGMENT_DIMENSIONS.includes(s.dimension)) throw new Error(`Unknown segment dimension: ${s.dimension}`);
    const where = { product_id_dimension_name: { product_id: productId, dimension: s.dimension, name: s.name } };
    const existing = await prisma.product_segments.findUnique({ where });
    if (!existing) {
      await prisma.product_segments.create({
        data: {
          organization_id: product.organization_id,
          product_id: productId,
          dimension: s.dimension,
          name: s.name,
          source_url: s.url,
        },
      });
      created += 1;
    } else if (existing.source_url !== s.url) {
      await prisma.product_segments.update({ where: { id: existing.id }, data: { source_url: s.url } });
    }
  }
  return { created, total: segments.length };
}

/**
 * Writes metadata.segments on the chunks of each segment's source page.
 * Idempotent; pass sourceId to tag one page only (used after re-indexing).
 */
export async function tagChunksWithSegments({ productId, sourceId = null }) {
  const segments = await prisma.product_segments.findMany({
    where: { product_id: productId, source_url: { not: null } },
    select: { dimension: true, name: true, source_url: true },
  });
  const tagsByUrl = new Map();
  for (const s of segments) {
    const list = tagsByUrl.get(s.source_url) || [];
    list.push(segmentTag(s.dimension, s.name));
    tagsByUrl.set(s.source_url, list);
  }

  let updated = 0;
  for (const [url, tags] of tagsByUrl) {
    updated += await prisma.$executeRawUnsafe(
      `UPDATE kb_chunks c
          SET metadata = jsonb_set(c.metadata, '{segments}', $1::jsonb)
         FROM kb_sources s
        WHERE c.source_id = s.id AND s.product_id = $2::uuid AND s.url = $3
          AND ($4::uuid IS NULL OR s.id = $4::uuid)`,
      JSON.stringify(tags),
      productId,
      url,
      sourceId,
    );
  }
  return { updated };
}
