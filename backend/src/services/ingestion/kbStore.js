/**
 * Raw SQL for kb_chunks: Prisma cannot write vector or tsvector columns directly
 * (same pattern as the ATS). Search is reciprocal rank fusion of vector and
 * keyword results (Road-Map doc 09, section 6).
 */
import prisma from '../../config/database.js';
import { toPgVector } from '../../ai/embeddings.js';
import { sha256 } from '../../utils/hash.js';

/**
 * Inserts one chunk. Identical content in the same product is stored once
 * (unique on product_id + content_hash); returns the new id, or null if it already existed.
 */
export async function insertChunk({
  organizationId,
  productId,
  sourceId,
  sourceType,
  content,
  metadata = {},
  embedding,
  embeddingModel,
  status = 'draft',
}) {
  const rows = await prisma.$queryRawUnsafe(
    `INSERT INTO kb_chunks
       (id, organization_id, product_id, source_id, source_type, status, content, content_hash,
        metadata, embedding, embedding_model, tsv)
     VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7,
             $8::jsonb, $9::vector, $10, to_tsvector('english', $6))
     ON CONFLICT (product_id, content_hash) DO NOTHING
     RETURNING id`,
    organizationId,
    productId,
    sourceId,
    sourceType,
    status,
    content,
    sha256(content),
    JSON.stringify(metadata),
    embedding ? toPgVector(embedding) : null,
    embeddingModel ?? null,
  );
  return rows[0]?.id ?? null;
}

/**
 * Hybrid search over one product's chunks: top 25 by cosine distance and top 25
 * by keyword rank (OR-matched), fused with RRF (k = 60).
 * @param {object} p
 * @param {string[]} [p.statuses]  learner-facing callers keep the default ['published'];
 *                                 admin tools and tests may include 'draft'
 * @param {string[]} [p.segments]  only chunks tagged with any of these, e.g. ["industry:finance"]
 */
export async function hybridSearch({ productId, query, queryVector, limit = 6, statuses = ['published'], segments = null }) {
  const scope = `product_id = $3::uuid AND status = ANY($5::text[])
                 AND ($6::text[] IS NULL OR metadata->'segments' ?| $6::text[])`;
  return prisma.$queryRawUnsafe(
    `WITH kw AS (
       SELECT replace(plainto_tsquery('english', $2)::text, ' & ', ' | ')::tsquery AS q
     ),
     vec AS (
       SELECT id, ROW_NUMBER() OVER (ORDER BY dist) AS rnk
       FROM (SELECT id, embedding <=> $1::vector AS dist
             FROM kb_chunks
             WHERE ${scope} AND embedding IS NOT NULL
             ORDER BY dist LIMIT 25) v
     ),
     fts AS (
       SELECT id, ROW_NUMBER() OVER (ORDER BY rank DESC) AS rnk
       FROM (SELECT id, ts_rank_cd(tsv, kw.q) AS rank
             FROM kb_chunks, kw
             WHERE ${scope} AND tsv @@ kw.q
             ORDER BY rank DESC LIMIT 25) f
     )
     SELECT c.id, c.content, c.metadata,
            COALESCE(1.0 / (60 + vec.rnk), 0) + COALESCE(1.0 / (60 + fts.rnk), 0) AS score
     FROM vec
     FULL OUTER JOIN fts ON vec.id = fts.id
     JOIN kb_chunks c ON c.id = COALESCE(vec.id, fts.id)
     ORDER BY score DESC
     LIMIT $4`,
    toPgVector(queryVector),
    query,
    productId,
    limit,
    statuses,
    segments?.length ? segments : null,
  );
}

/**
 * Marks a source's current chunks superseded (kept, never deleted, for
 * traceability). With keepHashes, chunks whose text is still on the page keep
 * their status (a published chunk stays published). Returns the superseded ids.
 */
export async function supersedeSourceChunks(sourceId, keepHashes = []) {
  const rows = await prisma.$queryRawUnsafe(
    `UPDATE kb_chunks SET status = 'superseded'
     WHERE source_id = $1::uuid AND status <> 'superseded' AND NOT (content_hash = ANY($2::text[]))
     RETURNING id`,
    sourceId,
    keepHashes,
  );
  return rows.map((r) => r.id);
}

/** Ids of a source's current chunks whose text is no longer on the page (what a re-index would supersede). */
export async function outgoingChunkIds(sourceId, keepHashes = []) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT id FROM kb_chunks
     WHERE source_id = $1::uuid AND status <> 'superseded' AND NOT (content_hash = ANY($2::text[]))`,
    sourceId,
    keepHashes,
  );
  return rows.map((r) => r.id);
}
