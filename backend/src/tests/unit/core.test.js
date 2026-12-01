import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { computeOverall, median, readinessBand } from '../../services/scoring/readiness.js';
import { shuffleOptions } from '../../services/quiz/shuffle.js';
import { chunkText, estimateTokens } from '../../services/ingestion/chunker.js';
import { parseSitemapXml, isExcluded, urlGroup } from '../../services/ingestion/sitemap.js';
import { hashValue, sha256 } from '../../utils/hash.js';
import { parseModelJson } from '../../utils/json.js';
import { istPeriodStart } from '../../utils/time.js';
import { toStrictJsonSchema } from '../../ai/jsonSchema.js';
import { renderPrompt } from '../../ai/prompts/index.js';

const SIX = ['product_knowledge', 'customer_understanding', 'sales_pitching', 'objection_handling', 'communication', 'closing'];

test('readiness: concept doc example averages to 79.7 and is below the pass mark', () => {
  const dims = SIX.map((key) => ({ key, weight: 1 }));
  const scores = [92, 85, 78, 65, 88, 70].map((score, i) => ({ key: SIX[i], score }));
  const overall = computeOverall(scores, dims);
  assert.equal(overall, 79.7);
  assert.equal(readinessBand(overall), 'training_required');
  assert.equal(readinessBand(80), 'ready');
});

test('readiness: weights are applied and a missing dimension fails', () => {
  const dims = [{ key: 'a', weight: 3 }, { key: 'b', weight: '1' }];
  assert.equal(computeOverall([{ key: 'a', score: 100 }, { key: 'b', score: 0 }], dims), 75);
  assert.throws(() => computeOverall([{ key: 'a', score: 100 }], dims), /Missing score/);
});

test('median of three certification runs', () => {
  assert.equal(median([70, 90, 80]), 80);
  assert.equal(median([1, 2, 3, 4]), 2.5);
});

test('shuffle keeps the correct answer findable by text', () => {
  const options = ['A', 'B', 'C', 'D'];
  for (let i = 0; i < 50; i += 1) {
    const { options: shuffled, correctIndex } = shuffleOptions(options, 'C');
    assert.equal(shuffled[correctIndex], 'C');
    assert.deepEqual([...shuffled].sort(), options);
  }
  assert.throws(() => shuffleOptions(options, 'E'), /not one of the options/);
});

test('chunker keeps chunks under the max size', () => {
  const paragraph = 'MeraWork records active and idle time across remote teams. '.repeat(20);
  const text = Array.from({ length: 12 }, () => paragraph).join('\n\n');
  const chunks = chunkText(text, { targetTokens: 450, maxTokens: 600 });
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(estimateTokens(c) <= 600, `chunk too large: ${estimateTokens(c)}`);
  assert.equal(chunks.join('').replace(/\s/g, '').length, text.replace(/\s/g, '').length);
});

test('sitemap: index and url sets parse, with lastmod', () => {
  const index = '<sitemapindex><sitemap><loc>https://mera.work/wp-sitemap-posts-page-1.xml</loc></sitemap></sitemapindex>';
  assert.deepEqual(parseSitemapXml(index).sitemaps, ['https://mera.work/wp-sitemap-posts-page-1.xml']);
  const set = '<urlset><url><loc>https://mera.work/features/time-tracking/</loc><lastmod>2026-11-20T10:00:00+00:00</lastmod></url>' +
    '<url><loc>https://mera.work/?a=1&amp;b=2</loc></url></urlset>';
  const { urls } = parseSitemapXml(set);
  assert.equal(urls.length, 2);
  assert.equal(urls[0].lastModified.toISOString(), '2026-11-20T10:00:00.000Z');
  assert.equal(urls[1].url, 'https://mera.work/?a=1&b=2');
  assert.equal(urls[1].lastModified, null);
});

test('sitemap: grouping and exclusion', () => {
  assert.equal(urlGroup('https://mera.work/'), 'home');
  assert.equal(urlGroup('https://mera.work/pricing/'), 'page');
  assert.equal(urlGroup('https://mera.work/solutions/ceo/'), 'solutions');
  assert.ok(isExcluded('https://mera.work/blog/time-tracking/x/', ['/blog/']));
  assert.ok(isExcluded('https://mera.work/blog', ['/blog/']));
  assert.ok(!isExcluded('https://mera.work/features/', ['/blog/']));
});

test('hashing is stable across key order', () => {
  assert.equal(hashValue({ a: 1, b: [1, { c: 2, d: 3 }] }), hashValue({ b: [1, { d: 3, c: 2 }], a: 1 }));
  assert.equal(sha256('abc').length, 64);
});

test('model JSON parsing accepts fenced output and rejects junk', () => {
  assert.deepEqual(parseModelJson('```json\n{"x":1}\n```').value, { x: 1 });
  assert.deepEqual(parseModelJson('{"x":2}').value, { x: 2 });
  assert.equal(parseModelJson('not json').ok, false);
  assert.equal(parseModelJson('').ok, false);
});

test('IST day starts at 18:30 UTC the previous day', () => {
  const now = new Date('2026-12-01T20:00:00Z'); // 01:30 IST on Dec 2
  assert.equal(istPeriodStart('day', now).toISOString(), '2026-12-01T18:30:00.000Z');
  assert.equal(istPeriodStart('month', now).toISOString(), '2026-11-30T18:30:00.000Z');
});

test('strict JSON schema closes every object', () => {
  const schema = z.object({ a: z.string(), list: z.array(z.object({ b: z.number() })) });
  const json = toStrictJsonSchema(schema);
  assert.equal(json.$schema, undefined);
  assert.equal(json.additionalProperties, false);
  assert.equal(json.properties.list.items.additionalProperties, false);
});

test('prompt rendering fails on a missing variable', () => {
  assert.equal(renderPrompt('Hi {{ name }}', { name: 'Coach' }), 'Hi Coach');
  assert.throws(() => renderPrompt('Hi {{name}}', {}), /Missing prompt variable/);
});
