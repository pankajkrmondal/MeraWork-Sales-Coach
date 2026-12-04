/**
 * Uploaded documents as knowledge sources (G2): PDF, DOCX, PPTX, TXT and Markdown.
 *
 * - The text is extracted on upload and stored in kb_sources (source_type
 *   "document"); the file itself is not kept. Re-upload to change a document.
 * - A document has no web address, so it gets a reference "doc://<source id>/<file name>"
 *   in kb_sources.url. Lessons, objections and the Assistant cite it like a page;
 *   the screens show it as plain text, not a link.
 * - Indexing (chunks and embeddings) runs in the worker on the "ingest" queue. New
 *   chunks are drafts, the same as website pages.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import prisma from '../../config/database.js';
import AppError from '../../utils/AppError.js';
import { sha256 } from '../../utils/hash.js';
import { supersedeSourceChunks } from '../ingestion/kbStore.js';

export const DOC_PREFIX = 'doc://';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_TEXT_CHARS = 400_000; // ~100k tokens: a long manual, not a book
const MIN_TEXT_CHARS = 50;

export const DOCUMENT_TYPES = Object.freeze({
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.pptx': 'pptx',
  '.txt': 'text',
  '.md': 'text',
});

export function isDocumentRef(url) {
  return typeof url === 'string' && url.startsWith(DOC_PREFIX);
}

export function documentRef(sourceId, fileName) {
  return `${DOC_PREFIX}${sourceId}/${encodeURIComponent(fileName)}`;
}

/** Collapses runs of blank lines and spaces; keeps paragraph breaks. */
export function cleanText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t\f\v ]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Slide text from a PPTX: every <a:t> run, slide by slide, then the speaker notes. */
export async function pptxText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const byNumber = (re) => Object.keys(zip.files)
    .map((name) => ({ name, n: Number(name.match(re)?.[1]) }))
    .filter((f) => Number.isFinite(f.n))
    .sort((a, b) => a.n - b.n);
  const runs = (xml) => [...xml.matchAll(/<a:p[ >][\s\S]*?<\/a:p>/g)]
    .map((p) => [...p[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => decodeXml(t[1])).join(''))
    .filter((line) => line.trim());
  const slides = byNumber(/^ppt\/slides\/slide(\d+)\.xml$/);
  const notes = new Map(
    await Promise.all(byNumber(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/).map(async (f) => [f.n, runs(await zip.file(f.name).async('string'))])),
  );
  const parts = [];
  for (const s of slides) {
    const lines = runs(await zip.file(s.name).async('string'));
    // Notes slides repeat the slide number as their last run; drop bare numbers
    const note = (notes.get(s.n) || []).filter((l) => !/^\d+$/.test(l.trim()));
    if (!lines.length && !note.length) continue;
    parts.push([`Slide ${s.n}`, ...lines, ...(note.length ? ['Notes:', ...note] : [])].join('\n'));
  }
  return parts.join('\n\n');
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

/** Plain text of an uploaded file. Throws a 422 the admin can act on. */
export async function extractText(buffer, fileName) {
  const kind = DOCUMENT_TYPES[path.extname(fileName).toLowerCase()];
  if (!kind) throw new AppError('Upload a PDF, Word (.docx), PowerPoint (.pptx), .txt or .md file.', 422);
  let text;
  try {
    if (kind === 'pdf') {
      const parser = new PDFParse({ data: new Uint8Array(buffer) });
      try {
        text = (await parser.getText()).text;
      } finally {
        await parser.destroy().catch(() => {});
      }
    } else if (kind === 'docx') {
      text = (await mammoth.extractRawText({ buffer })).value;
    } else if (kind === 'pptx') {
      text = await pptxText(buffer);
    } else {
      text = buffer.toString('utf8');
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(`Could not read ${fileName}: ${err.message}`, 422);
  }
  // pdf-parse marks page breaks as "-- 1 of 12 --"
  text = cleanText(text.replace(/^-- \d+ of \d+ --$/gm, ''));
  if (text.length < MIN_TEXT_CHARS) {
    throw new AppError(`${fileName} has almost no text. A scanned PDF needs OCR first; upload a text version.`, 422);
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw new AppError(`${fileName} is too long (${Math.round(text.length / 1000)}k characters; the limit is ${MAX_TEXT_CHARS / 1000}k). Split it into parts.`, 422);
  }
  return { text, kind };
}

function documentView(s) {
  return {
    id: s.id,
    title: s.title,
    url: s.url,
    file_name: decodeURIComponent(s.url.slice(s.url.indexOf('/', DOC_PREFIX.length) + 1)),
    status: s.status,
    characters: s.text?.length ?? 0,
    fetched_at: s.fetched_at,
    created_at: s.created_at,
    chunks: s._chunks ?? null,
  };
}

/** Documents of a product (active first), with their current chunk counts. */
export async function listDocuments(productId) {
  const rows = await prisma.kb_sources.findMany({
    where: { product_id: productId, source_type: 'document', status: { not: 'removed' } },
    orderBy: [{ created_at: 'desc' }],
  });
  const counts = await prisma.kb_chunks.groupBy({
    by: ['source_id'],
    where: { source_id: { in: rows.map((r) => r.id) }, status: { not: 'superseded' } },
    _count: { _all: true },
  });
  const byId = new Map(counts.map((c) => [c.source_id, c._count._all]));
  return rows.map((r) => documentView({ ...r, _chunks: byId.get(r.id) ?? 0 }));
}

/**
 * Stores a new document, or new text for an existing one (replaceId).
 * @returns {Promise<{ document, unchanged: boolean }>} index it unless unchanged
 */
export async function saveDocument({ product, file, title = null, replaceId = null }) {
  const fileName = path.basename(file.originalname || 'document').slice(0, 200);
  const { text } = await extractText(file.buffer, fileName);
  const hash = sha256(text);
  const cleanTitle = (title || '').trim() || path.basename(fileName, path.extname(fileName));

  if (replaceId) {
    const current = await prisma.kb_sources.findFirst({ where: { id: replaceId, product_id: product.id, source_type: 'document', status: 'active' } });
    if (!current) throw new AppError('Document not found.', 404);
    if (current.content_hash === hash) {
      const same = await prisma.kb_sources.update({ where: { id: current.id }, data: { title: cleanTitle } });
      return { document: documentView(same), unchanged: true };
    }
    const updated = await prisma.kb_sources.update({
      where: { id: current.id },
      data: { title: cleanTitle, text, content_hash: hash, fetched_at: new Date(), url: documentRef(current.id, fileName) },
    });
    return { document: documentView(updated), unchanged: false };
  }

  const duplicate = await prisma.kb_sources.findFirst({
    where: { product_id: product.id, source_type: 'document', status: 'active', content_hash: hash },
    select: { title: true },
  });
  if (duplicate) throw new AppError(`This document is already uploaded as "${duplicate.title}".`, 409);

  const id = randomUUID();
  const created = await prisma.kb_sources.create({
    data: {
      id,
      organization_id: product.organization_id,
      product_id: product.id,
      source_type: 'document',
      url: documentRef(id, fileName),
      title: cleanTitle,
      url_group: 'documents',
      content_hash: hash,
      text,
      status: 'active',
      fetched_at: new Date(),
    },
  });
  return { document: documentView(created), unchanged: false };
}

/** Takes a document out of the knowledge base: its chunks are superseded (kept for traceability). */
export async function removeDocument(sourceId) {
  const source = await prisma.kb_sources.findFirst({ where: { id: sourceId, source_type: 'document' } });
  if (!source) throw new AppError('Document not found.', 404);
  const superseded = await supersedeSourceChunks(source.id, []);
  await prisma.kb_sources.update({ where: { id: source.id }, data: { status: 'removed' } });
  return { removed: source.id, chunksSuperseded: superseded.length };
}
