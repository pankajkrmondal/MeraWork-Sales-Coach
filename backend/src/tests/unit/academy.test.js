// G3a Build academy: the planner (pure; no database, no AI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACADEMY_COST, planAcademy } from '../../services/course/academy.service.js';
import { isStepBusy, STALE_AFTER_MS } from '../../services/products/onboarding.service.js';

const lesson = (id, status, hasText = status !== 'planned') => ({ id, title: `Lesson ${id}`, status, has_text: hasText });
const mod = (id, n, status, lessons) => ({ id, title: `Module ${n}`, sort_order: n, status, lessons });

test('no modules: write the outline, nothing else', () => {
  const p = planAcademy({ modules: [] });
  assert.equal(p.stage, 'outline');
  assert.equal(p.canRun, true);
  assert.equal(p.todo.outline, true);
  assert.equal(p.estimate.total, ACADEMY_COST.outline);
});

test('a draft outline waits for approval; the AI has nothing to do', () => {
  const p = planAcademy({ modules: [mod('m1', 1, 'draft', [lesson('a', 'planned')]), mod('m2', 2, 'draft', [])] });
  assert.equal(p.stage, 'approve_outline');
  assert.equal(p.canRun, false);
  assert.equal(p.waiting.outline, 2);
  assert.equal(p.todo.lessons.length, 0);
  assert.equal(p.estimate.total, 0);
});

test('only lessons without text are written: written drafts (a reviewer may have edited them) wait for review', () => {
  const p = planAcademy({
    modules: [
      mod('m1', 1, 'outline_approved', [lesson('a', 'planned'), lesson('b', 'draft'), lesson('c', 'approved'), lesson('d', 'draft', false)]),
    ],
  });
  assert.equal(p.stage, 'lessons');
  assert.deepEqual(p.todo.lessons.map((l) => l.lessonId), ['a', 'd']);
  assert.equal(p.waiting.lessons, 1); // b
  assert.deepEqual(p.waiting.publish, []);
  assert.equal(p.estimate.lessons, 2 * ACADEMY_COST.lesson);
});

test('a module whose lessons are all approved waits to be published; questions only for published modules', () => {
  const p = planAcademy({ modules: [mod('m1', 1, 'outline_approved', [lesson('a', 'approved'), lesson('b', 'approved')])] });
  assert.equal(p.stage, 'review');
  assert.equal(p.canRun, false);
  assert.deepEqual(p.waiting.publish.map((m) => m.moduleId), ['m1']);
  assert.equal(p.todo.pools.length, 0);
});

test('published modules: write missing pools, check unverified, skip complete ones; count questions waiting', () => {
  const p = planAcademy({
    modules: [mod('m1', 1, 'published', [lesson('a', 'approved'), lesson('b', 'approved'), lesson('c', 'approved'), lesson('d', 'approved')])],
    questionCounts: {
      a: { verified: 9, flagged: 1 }, // complete: skip
      b: { unverified: 3, checked: 7 }, // check only
      c: { checked: 2 }, // short set: write
      // d: none → write
    },
  });
  assert.equal(p.stage, 'questions');
  assert.deepEqual(p.todo.pools.map((x) => [x.lessonId, x.step]), [['b', 'check'], ['c', 'write'], ['d', 'write']]);
  assert.equal(p.waiting.questions, 9);
  assert.equal(p.waiting.flagged, 1);
  assert.equal(p.estimate.questions, Math.round((2 * ACADEMY_COST.questionWrite + ACADEMY_COST.questionCheck) * 10000) / 10000);
});

test('everything published with full, approved pools: done', () => {
  const p = planAcademy({
    modules: [mod('m1', 1, 'published', [lesson('a', 'approved')])],
    questionCounts: { a: { verified: 40 } },
  });
  assert.equal(p.stage, 'done');
  assert.equal(p.canRun, false);
  // A flagged question still needs a reviewer
  const q = planAcademy({ modules: [mod('m1', 1, 'published', [lesson('a', 'approved')])], questionCounts: { a: { verified: 39, flagged: 1 } } });
  assert.equal(q.stage, 'review');
});

test('a long run with a fresh heartbeat is never taken as dead', () => {
  const now = Date.now();
  const old = new Date(now - STALE_AFTER_MS - 60_000).toISOString();
  assert.equal(isStepBusy({ state: 'running', started_at: old }, now), false);
  assert.equal(isStepBusy({ state: 'running', started_at: old, heartbeat_at: new Date(now - 5_000).toISOString() }, now), true);
});
