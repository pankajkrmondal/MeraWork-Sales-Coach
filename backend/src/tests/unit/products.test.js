// G2 product onboarding: pure helpers (no database, no AI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { effectiveSettings, loadProductData } from '../../services/products/productData.js';
import { defaultSitemap, normalizePaths } from '../../services/products/productAdmin.service.js';
import { isStepBusy, objectionGroupsFor, STALE_AFTER_MS } from '../../services/products/onboarding.service.js';
import { cleanText, documentRef, extractText, isDocumentRef, pptxText } from '../../services/products/documents.service.js';
import { isCoursePage } from '../../services/course/outline.service.js';

test('saved settings win over the data file; a missing part falls back to the file', () => {
  const merawork = { slug: 'merawork', settings: { facts: { pricing_rule: 'saved rule' } } };
  assert.equal(loadProductData(merawork, 'product', {}).pricing_rule, 'saved rule');
  assert.equal(loadProductData(merawork, 'course', {}).comparison_path, '/comparisons/'); // from the file
  assert.ok(loadProductData('merawork', 'product', {}).pricing_rule.length > 20); // slug: file only
  assert.deepEqual(loadProductData({ slug: 'no-such-product', settings: {} }, 'personas', []), []);
  const { origin } = effectiveSettings(merawork);
  assert.equal(origin.facts, 'saved');
  assert.equal(origin.course, 'file');
  assert.equal(effectiveSettings({ slug: 'no-such-product', settings: {} }).origin.segments, 'none');
});

test('paths are normalised to /prefix/ and the sitemap defaults to the site root', () => {
  assert.deepEqual(normalizePaths(['blog', '/blog/', 'https://x.com/careers', ' ', '/a/b']), ['/blog/', '/careers/', '/a/b/']);
  assert.equal(defaultSitemap('https://Example.com/products/'), 'https://example.com/sitemap.xml');
  assert.equal(defaultSitemap(null), null);
});

test('a step is busy only while queued or running and not stale', () => {
  const now = Date.now();
  assert.equal(isStepBusy(undefined, now), false);
  assert.equal(isStepBusy({ state: 'done', queued_at: new Date(now).toISOString() }, now), false);
  assert.equal(isStepBusy({ state: 'queued', queued_at: new Date(now - 1000).toISOString() }, now), true);
  assert.equal(isStepBusy({ state: 'running', started_at: new Date(now - STALE_AFTER_MS - 1).toISOString() }, now), false);
});

test('objection groups: own groups plus one per known segment dimension', () => {
  const groups = objectionGroupsFor({ groups: [{ key: 'trust', urls: ['https://x.com/a'] }] }, ['role', 'industry', 'bogus']);
  assert.deepEqual(groups.map((g) => g.key), ['trust', 'segments:role', 'segments:industry']);
  assert.match(groups[1].focus, /role segment profiles/);
  assert.deepEqual(objectionGroupsFor(null, []), []);
});

test('document references look like URLs and pass the course page filter', () => {
  const ref = documentRef('0b4c6c1e-0000-4000-8000-000000000000', 'Price list 2026.pdf');
  assert.equal(ref, 'doc://0b4c6c1e-0000-4000-8000-000000000000/Price%20list%202026.pdf');
  assert.ok(isDocumentRef(ref));
  assert.equal(isDocumentRef('https://mera.work/'), false);
  assert.equal(isCoursePage(ref, { excludePaths: ['/blog/'], comparisonPath: '/comparisons/' }), true);
});

test('text is cleaned and unsupported or empty files are refused', async () => {
  assert.equal(cleanText('a\r\n\r\n\r\n\r\nb   c\t d\u0000'), 'a\n\nb c d');
  const body = 'MeraWork tracks time and activity for office, remote and hybrid teams. '.repeat(2);
  assert.equal((await extractText(Buffer.from(body), 'notes.md')).text, body.trim());
  await assert.rejects(extractText(Buffer.from(body), 'sheet.xlsx'), /Upload a PDF/);
  await assert.rejects(extractText(Buffer.from('tiny'), 'notes.txt'), /almost no text/);
});

test('PPTX: slide text in slide order, notes without the slide number', async () => {
  const slide = (texts) => `<p:sld><p:cSld><p:spTree>${texts.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:spTree></p:cSld></p:sld>`;
  const zip = new JSZip();
  zip.file('ppt/slides/slide10.xml', slide(['Pricing', 'From $3 per user']));
  zip.file('ppt/slides/slide2.xml', slide(['Why MeraWork', 'Q&amp;A']));
  zip.file('ppt/notesSlides/notesSlide2.xml', slide(['Ask about team size', '2']));
  const text = await pptxText(await zip.generateAsync({ type: 'nodebuffer' }));
  assert.equal(text, 'Slide 2\nWhy MeraWork\nQ&A\nNotes:\nAsk about team size\n\nSlide 10\nPricing\nFrom $3 per user');
});
