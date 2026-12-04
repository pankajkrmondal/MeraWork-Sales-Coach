// G2c: reading JavaScript websites and sites without a sitemap (pure parts; no network, no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsBrowser } from '../../services/ingestion/pageReader.js';
import { extractLinks, isDisallowed, normalizeLink, parseRobots } from '../../services/ingestion/crawler.js';
import { websiteSettings } from '../../services/sync/websiteSync.service.js';

const longText = 'Acme helps small warehouses track stock, orders and shipments in one place. '.repeat(10);

test('a page needs the browser when its source has almost no text or an empty app root', () => {
  assert.equal(needsBrowser('<div id="root"></div>', ''), true);
  assert.equal(needsBrowser('<body><p>Hi</p></body>', 'Hi'), true);
  assert.equal(needsBrowser('<div id="__next"></div><p>…</p>', 'x'.repeat(600)), true);
  assert.equal(needsBrowser('<noscript>x</noscript>', `Please enable JavaScript to use this site. ${'x'.repeat(400)}`), true);
  assert.equal(needsBrowser(`<main>${longText}</main>`, longText), false);
  assert.equal(needsBrowser('<div id="root"></div>', 'y'.repeat(1500)), false); // server-rendered app with text
});

test('links: same site only, no files, no query or fragment, site form kept', () => {
  const origin = 'https://www.acme.com';
  assert.equal(normalizeLink('/pricing/#plans', 'https://www.acme.com/', origin), 'https://www.acme.com/pricing/');
  assert.equal(normalizeLink('https://acme.com/about?ref=nav', 'https://www.acme.com/', origin), 'https://www.acme.com/about');
  assert.equal(normalizeLink('http://www.acme.com/x', 'https://www.acme.com/', origin), 'https://www.acme.com/x');
  assert.equal(normalizeLink('https://other.com/', 'https://www.acme.com/', origin), null);
  assert.equal(normalizeLink('/brochure.pdf', 'https://www.acme.com/', origin), null);
  assert.equal(normalizeLink('mailto:a@b.c', 'https://www.acme.com/', origin), null);
  assert.equal(normalizeLink('javascript:void(0)', 'https://www.acme.com/', origin), null);
  assert.equal(normalizeLink('features', 'https://www.acme.com/product/', origin), 'https://www.acme.com/product/features');

  const html = `<a href="/a/">A</a><a href='/a'>A again</a><a href=/b>B</a><a href="/c" rel="nofollow">C</a>
    <a href="https://x.org/">X</a><a href="/logo.png">img</a><a class="k" href="/d?x=1&amp;y=2">D</a>`;
  assert.deepEqual(extractLinks(html, 'https://www.acme.com/'), [
    'https://www.acme.com/a/',
    'https://www.acme.com/b',
    'https://www.acme.com/d',
  ]);
  assert.deepEqual(extractLinks('<base href="/docs/"><a href="intro">i</a>', 'https://www.acme.com/'), ['https://www.acme.com/docs/intro']);
  // Links inside scripts and comments are not page links
  assert.deepEqual(extractLinks('<script>x = \'<a href="/js-only/">\'</script><!-- <a href="/old/"> --><a href="/real/">r</a>', 'https://www.acme.com/'), ['https://www.acme.com/real/']);
});

test('robots.txt: disallow rules for all agents and sitemap lines', () => {
  const robots = parseRobots(`
User-agent: Googlebot
Disallow: /only-google/

User-agent: SomeBot
User-agent: *
Disallow: /admin/
Disallow: /cart*
Allow: /admin/public/
Disallow:
# comment
Sitemap: https://www.acme.com/sitemap_index.xml
`);
  assert.deepEqual(robots.disallow, ['/admin/', '/cart']);
  assert.deepEqual(robots.sitemaps, ['https://www.acme.com/sitemap_index.xml']);
  assert.equal(isDisallowed('https://www.acme.com/admin/x', robots.disallow), true);
  assert.equal(isDisallowed('https://www.acme.com/cart/1', robots.disallow), true);
  assert.equal(isDisallowed('https://www.acme.com/only-google/', robots.disallow), false);
  assert.deepEqual(parseRobots('').disallow, []);
});

test('website reading: unset means page source only (as before G2c), 300 pages', () => {
  assert.deepEqual(websiteSettings({ settings: {} }), { fetch_mode: 'http', max_pages: 300 });
  assert.deepEqual(websiteSettings({ settings: { website: { fetch_mode: 'browser', max_pages: 50 } } }), { fetch_mode: 'browser', max_pages: 50 });
  assert.deepEqual(websiteSettings({ settings: { website: { fetch_mode: 'nonsense', max_pages: 99999 } } }), { fetch_mode: 'http', max_pages: 2000 });
});
