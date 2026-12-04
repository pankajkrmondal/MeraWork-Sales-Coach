import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeModuleStates } from '../../services/learner/progress.service.js';
import { textToHtml } from '../../services/email/email.service.js';

test('email: text becomes escaped HTML paragraphs with line breaks', () => {
  const html = textToHtml('Hello <b>Ana</b>,\n\nCode: 123456\nThanks & bye');
  assert.match(html, /<p>Hello &lt;b&gt;Ana&lt;\/b&gt;,<\/p><p>Code: 123456<br>Thanks &amp; bye<\/p>/);
});

const modules = [
  { id: 'm1', lessons: [{ id: 'a' }, { id: 'b' }] },
  { id: 'm2', lessons: [{ id: 'c' }] },
  { id: 'm3', lessons: [{ id: 'd' }] },
];
const base = { quizModuleIds: new Set(), passedModuleIds: new Set(), strictOrder: true, bypassLocks: false };

test('locks: only the first module is open at the start', () => {
  const s = computeModuleStates(modules, { ...base, completedLessonIds: new Set() });
  assert.deepEqual(s.map((m) => m.unlocked), [true, false, false]);
  assert.deepEqual(s.map((m) => m.complete), [false, false, false]);
});

test('locks: reading every lesson opens the next module, not the one after', () => {
  const s = computeModuleStates(modules, { ...base, completedLessonIds: new Set(['a', 'b']) });
  assert.deepEqual(s.map((m) => m.unlocked), [true, true, false]);
  assert.equal(s[0].lessonsDone, 2);
});

test('locks: once a module has a quiz, it must be passed too', () => {
  const quiz = { ...base, quizModuleIds: new Set(['m1']), completedLessonIds: new Set(['a', 'b']) };
  assert.deepEqual(computeModuleStates(modules, quiz).map((m) => m.unlocked), [true, false, false]);
  const passed = computeModuleStates(modules, { ...quiz, passedModuleIds: new Set(['m1']) });
  assert.deepEqual(passed.map((m) => m.unlocked), [true, true, false]);
});

test('locks: a later module completed out of order does not open what follows a gap', () => {
  const s = computeModuleStates(modules, { ...base, completedLessonIds: new Set(['c']) });
  assert.deepEqual(s.map((m) => m.unlocked), [true, false, false]);
});

test('locks: admins and non-strict programs see everything open', () => {
  assert.ok(computeModuleStates(modules, { ...base, completedLessonIds: new Set(), bypassLocks: true }).every((m) => m.unlocked));
  assert.ok(computeModuleStates(modules, { ...base, completedLessonIds: new Set(), strictOrder: false }).every((m) => m.unlocked));
});
