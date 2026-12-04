import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPageText, htmlToText } from '../../services/ingestion/htmlToText.js';
import { segmentTag } from '../../services/segments/segmentRegistry.js';
import { sanitizeItems } from '../../services/objections/objectionLibrary.service.js';

test('htmlToText: mock screens become their label; sample names and numbers are dropped', () => {
  const html = `<main><h1>Overview</h1>
    <figure class="shot scr"><div class="scr-win" role="img" aria-label="Dashboard organisation view">
      <div class="scr-head"><b>Hi Riya Mehta, Good Afternoon</b><span>16th October, 2026</span></div>
      <div>136</div><div>All Devices</div></div></figure>
    <p>Real product text.</p></main>`;
  const text = htmlToText(html);
  assert.match(text, /\[Screen: Dashboard organisation view\]/);
  assert.match(text, /Real product text\./);
  assert.doesNotMatch(text, /Riya|136|All Devices/);
});

test('htmlToText: blog cards, calculator controls and live results are skipped', () => {
  const html = `<main>
    <h2>Latest from the blog</h2><article class="pc"><span>10 Best Tools</span><span>30 Nov 2026</span></article>
    <label>Number of users</label><button>&minus;</button><input value="10"><button>+</button>
    <div aria-live="polite"><p>$360 per year</p></div>
    <p>Prices are per user per month.</p></main>`;
  const text = htmlToText(html);
  assert.doesNotMatch(text, /10 Best Tools|\$360|−|\+/);
  assert.match(text, /Prices are per user per month\./);
});

test('htmlToText: arrow call-to-action links are removed, inline or aria-hidden', () => {
  const html = `<main><p>A team moved to remote work. <span>Read the story<span aria-hidden="true"> &rarr;</span></span></p>
    <p><a href="/x">Learn more &rarr;</a></p>
    <p>All features are included in the free trial. <a href="/s">Start free &rarr;</a></p></main>`;
  const text = htmlToText(html);
  assert.doesNotMatch(text, /Read the story|Learn more|Start free|→/);
  assert.match(text, /A team moved to remote work\./);
  assert.match(text, /All features are included in the free trial\./);
});

test('cleanPageText: empty bullets, button-only lines and trailing button labels go', () => {
  const text = cleanPageText(' *\n *\nStart free\nStart Free. 14 day free trial, no card needed. Book a Free Demo See Pricing\nKeep me');
  assert.equal(text, 'Start Free. 14 day free trial, no card needed.\nKeep me');
});

test('objection library: invented sources, unknown tags, discounts and duplicates are removed', () => {
  const base = { category: 'price', proof_point: '', competitor: '', segment_tags: [], source_urls: ['https://x/pricing/'] };
  const items = [
    { ...base, objection: 'Too expensive', response: 'All features for $3 a user.', segment_tags: ['size:smbs', 'size:made-up'] },
    { ...base, objection: 'Too expensive', response: 'All features for $3 a user.' }, // duplicate
    { ...base, objection: 'Any deal?', response: 'We give a 20% discount this month.' },
    { ...base, objection: 'Is it fair?', response: 'Yes.', source_urls: ['https://invented/'] },
    { ...base, category: 'nonsense', objection: 'Hmm', response: 'Fine.', competitor: ' Hubstaff ' },
  ];
  const { kept, dropped } = sanitizeItems(items, { allowedUrls: ['https://x/pricing/'], allowedTags: ['size:smbs'] });
  assert.equal(kept.length, 2);
  assert.deepEqual(kept[0].segment_tags, ['size:smbs']);
  assert.equal(kept[0].proof_point, null);
  assert.equal(kept[1].category, 'other');
  assert.equal(kept[1].competitor, 'Hubstaff');
  assert.deepEqual(dropped.map((d) => d.reason).sort(), ['mentions a discount or promotion', 'no valid source URL']);
});

test('segmentTag: dimension and slugged name', () => {
  assert.equal(segmentTag('industry', 'IT and Software'), 'industry:it-and-software');
  assert.equal(segmentTag('role', 'CIO/CTO'), 'role:cio-cto');
});
