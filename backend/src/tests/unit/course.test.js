import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCoursePage, normalizeOutline, pageHeadings } from '../../services/course/outline.service.js';
import { checkLessonOutput, rankObjections } from '../../services/course/lesson.service.js';

test('discount guard: advice against discounts passes, amounts are caught', async () => {
  const { mentionsDiscountAmount } = await import('../../utils/contentGuards.js');
  for (const ok of ['Never offer discounts, coupons or special deals.', 'There are no discounts to offer.', 'Yearly is $3 instead of $4 per user per month.']) {
    assert.equal(mentionsDiscountAmount(ok), false, ok);
  }
  for (const bad of ['Get 20% off this month.', 'We gave them a 15% discount.', 'A discount of ₹50 per user.', 'Offer $1 off per seat.', 'a 10% promotional rate']) {
    assert.equal(mentionsDiscountAmount(bad), true, bad);
  }
});

test('rankObjections: own pages first, then module segments, approved before draft, capped', () => {
  const o = (id, urls, tags, status = 'draft') => ({ id, source_urls: urls, segment_tags: tags, status });
  const list = [
    o('generic', ['https://x/other/'], []),
    o('segment', ['https://x/other/'], ['role:cfo']),
    o('approved', ['https://x/other/'], [], 'approved'),
    o('own-page', ['https://x/pricing/'], []),
  ];
  const ranked = rankObjections(list, { lessonUrls: ['https://x/pricing/'], segmentTags: ['role:cfo'], max: 3 });
  assert.deepEqual(ranked.map((x) => x.id), ['own-page', 'segment', 'approved']);
});

test('pageHeadings: short heading lines only, no sentences, bullets, steps or screens', () => {
  const text = 'Track hours automatically\n\nMera Work records time.\n * a bullet\n01\nHow it works\n[Screen: Dashboard]\nHow it works\nWho uses it';
  assert.deepEqual(pageHeadings(text), ['Track hours automatically', 'How it works', 'Who uses it']);
});

test('isCoursePage: excluded paths and non-top competitors are left out', () => {
  const settings = { excludePaths: ['/signup/', '/roadmap/'], comparisonPath: '/comparisons/', topCompetitors: ['Hubstaff', 'Time Doctor'] };
  assert.equal(isCoursePage('https://x.com/pricing/', settings), true);
  assert.equal(isCoursePage('https://x.com/signup/', settings), false);
  assert.equal(isCoursePage('https://x.com/comparisons/time-doctor-alternative/', settings), true);
  assert.equal(isCoursePage('https://x.com/comparisons/teramind-alternative/', settings), false);
  assert.equal(isCoursePage('https://x.com/comparisons/', settings), true);
});

test('normalizeOutline: concept IDs, unknown pages and tags removed, warnings listed', () => {
  const outline = {
    modules: [
      {
        title: ' Pricing ', kind: 'product', summary: 'S', objectives: ['Explain prices'],
        concepts: [{ name: 'Per user', description: 'D' }, { name: 'Trial', description: 'D' }],
        segment_tags: ['size:smbs', 'size:invented'],
        lessons: [
          { title: 'Plans', focus: 'F', source_pages: ['P001', ' p001', 'P999'], objection_categories: ['price'] },
          { title: 'Empty', focus: 'F', source_pages: [], objection_categories: [] },
        ],
      },
      {
        title: 'Closing', kind: 'skills', summary: 'S', objectives: [], concepts: [{ name: 'Ask', description: 'D' }], segment_tags: [],
        lessons: [{ title: 'Next steps', focus: 'F', source_pages: [], objection_categories: ['price'] }],
      },
    ],
  };
  const pages = [{ id: 'P001', url: 'https://x/pricing/' }];
  const { modules, warnings } = normalizeOutline(outline, { pages, allowedTags: ['size:smbs'] });
  assert.equal(modules[0].title, 'Pricing');
  assert.deepEqual(modules[0].concepts.map((c) => c.id), ['M01-C1', 'M01-C2']);
  assert.deepEqual(modules[1].concepts.map((c) => c.id), ['M02-C1']);
  assert.deepEqual(modules[0].segment_tags, ['size:smbs']);
  assert.deepEqual(modules[0].source_urls, ['https://x/pricing/']);
  assert.equal(warnings.length, 2); // removed page; empty lesson. A skills lesson without pages is fine.
  assert.match(warnings[0], /^M01 "Plans": removed page IDs not in the inventory: P999$/);
  assert.match(warnings[1], /^M01 "Empty": no source pages or objection categories/);
});

test('checkLessonOutput: invented URLs removed; discounts and short lessons flagged', () => {
  const long = 'word '.repeat(300);
  const ok = checkLessonOutput({ content_md: long, key_points: ['a'], source_urls: ['https://x/a/', 'https://bad/'] }, ['https://x/a/']);
  assert.deepEqual(ok.sourceUrls, ['https://x/a/']);
  assert.equal(ok.warnings.length, 1);
  const bad = checkLessonOutput({ content_md: 'Get 20% off this week.', key_points: [], source_urls: [] }, ['https://x/a/']);
  assert.ok(bad.warnings.some((w) => /discount/.test(w)));
  assert.ok(bad.warnings.some((w) => /Short lesson/.test(w)));
  assert.ok(bad.warnings.some((w) => /cites no source/.test(w)));
});

test('lesson revision: warnings, running rewrite and approval blockers', async () => {
  const { approvalBlocker, revisionWarnings, rewriteRunning, STALE_AI_MS } = await import('../../services/course/lessonRevision.service.js');
  const long = 'MeraWork tracks time and activity. '.repeat(60);
  assert.deepEqual(revisionWarnings(long, ['Point one']), []);
  assert.match(revisionWarnings('Too short.', [])[0], /Short lesson/);
  assert.match(revisionWarnings(long, ['Offer 20% off to close'])[0], /discount amount/);
  assert.match(revisionWarnings(`${long} Never offer discounts.`, [])[0], /Mentions discounts/);

  const now = Date.now();
  assert.equal(rewriteRunning({ ai_status: 'running', updated_at: new Date(now - 60_000) }, now), true);
  assert.equal(rewriteRunning({ ai_status: 'running', updated_at: new Date(now - STALE_AI_MS - 1) }, now), false, 'a lost rewrite does not block forever');
  assert.equal(rewriteRunning({ ai_status: 'failed', updated_at: new Date(now) }, now), false);

  const lesson = { content_md: long, key_points: ['A'] };
  const draft = { status: 'draft', ai_status: 'none', updated_at: new Date(now), content_md: `${long} New fact.`, key_points: ['A'] };
  assert.equal(approvalBlocker(draft, lesson), null);
  assert.match(approvalBlocker({ ...draft, status: 'approved' }, lesson), /already approved/);
  assert.match(approvalBlocker({ ...draft, ai_status: 'running' }, lesson), /still running/);
  assert.match(approvalBlocker({ ...draft, content_md: '  ' }, lesson), /no text/);
  assert.match(approvalBlocker({ ...draft, key_points: ['Give a 15% discount'] }, lesson), /discount amount/);
  assert.match(approvalBlocker({ ...draft, content_md: long }, lesson), /same as the live lesson/);
  assert.equal(approvalBlocker({ ...draft, content_md: long, key_points: ['B'] }, lesson), null, 'a key-point change alone is a change');
});
