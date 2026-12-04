import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateQuestions, questionsPerLesson, lessonPoolStep, minQuestions } from '../../services/quiz/questionPool.service.js';
import { drawQuestions, gradeAttempt } from '../../services/quiz/quiz.service.js';

test('lessonPoolStep: writes once, re-checks unverified, never rewrites because of flags', () => {
  const p = { perLesson: 10 };
  assert.equal(minQuestions(10), 6);
  assert.equal(minQuestions(14), 9);
  assert.equal(lessonPoolStep({}, p), 'write');
  assert.equal(lessonPoolStep({ checked: 10 }, p), 'skip');
  // a near-duplicate, a failed answer check or a retirement must not trigger a rewrite of the set
  assert.equal(lessonPoolStep({ checked: 8, flagged: 2 }, p), 'skip');
  assert.equal(lessonPoolStep({ checked: 2, flagged: 8 }, p), 'skip');
  assert.equal(lessonPoolStep({ checked: 3, retired: 7 }, p), 'skip');
  assert.equal(lessonPoolStep({ verified: 10 }, p), 'skip');
  // a short set left by a failed write (3 Dec: 1 question of 10–14) is written again
  assert.equal(lessonPoolStep({ checked: 1 }, p), 'write');
  assert.equal(lessonPoolStep({ checked: 1 }, { perLesson: 14 }), 'write');
  assert.equal(lessonPoolStep({ checked: 7, flagged: 1 }, { perLesson: 14 }), 'write');
  assert.equal(lessonPoolStep({ checked: 9 }, { perLesson: 14 }), 'skip');
  // stopped between write and check, or sent back by a lesson revision
  assert.equal(lessonPoolStep({ unverified: 10 }, p), 'check');
  assert.equal(lessonPoolStep({ checked: 4, unverified: 6 }, p), 'check');
  assert.equal(lessonPoolStep({ checked: 10, flagged: 2 }, { ...p, force: true }), 'write');
});

const good = {
  concept_id: 'M01-C1', type: 'mcq', difficulty: 'easy', stem: 'Which states does the agent record?',
  options: ['Active, idle, away, offline', 'Only active', 'Keystrokes typed', 'Screen audio'],
  correct_option_text: 'Active, idle, away, offline', explanation: 'The lesson lists four states.', segment_tags: ['role:cfo', 'role:invented'],
};

test('validateQuestions: keeps good questions, cleans tags, drops broken ones with reasons', () => {
  const qs = [
    good,
    { ...good, stem: good.stem }, // repeat
    { ...good, stem: 'A buyer asks about the price of the plan?', correct_option_text: 'Not an option' },
    { ...good, stem: 'How many options does this question have here?', options: ['A', 'B', 'C'], correct_option_text: 'A' },
    { ...good, stem: 'Which of these is true about the tracking agent?', options: ['A', 'B', 'C', 'All of the above'], correct_option_text: 'A' },
    { ...good, stem: 'What concept is this question about exactly?', concept_id: 'M09-C9' },
    { ...good, stem: 'What should you offer a buyer who hesitates?', options: ['A 20% discount', 'B', 'C', 'D'], correct_option_text: 'B' },
    { ...good, type: 'true_false', stem: 'The agent records what people type on keyboards.', options: ['True', 'False'], correct_option_text: 'False' },
    { ...good, type: 'true_false', stem: 'The agent records audio from the microphone.', options: ['Yes', 'No'], correct_option_text: 'No' },
  ];
  const { kept, dropped } = validateQuestions(qs, { conceptIds: ['M01-C1'], allowedTags: ['role:cfo'] });
  assert.equal(kept.length, 2);
  assert.deepEqual(kept[0].segment_tags, ['role:cfo']);
  assert.equal(kept[1].type, 'true_false');
  assert.deepEqual(dropped.map((d) => d.reason), [
    'repeated question',
    'correct answer is not exactly one of the options',
    'needs 4 options, has 3',
    'uses "all/none of the above"',
    'unknown concept M09-C9',
    'mentions a discount amount',
    'true/false needs exactly True and False',
  ]);
});

test('questionsPerLesson: about 40 per module, at least 6 per lesson', () => {
  assert.equal(questionsPerLesson(4), 10);
  assert.equal(questionsPerLesson(5), 8);
  assert.equal(questionsPerLesson(10), 6);
});

const pool = [];
for (const c of ['C1', 'C2', 'C3', 'C4']) for (let i = 0; i < 5; i += 1) pool.push({ id: `${c}-${i}`, concept_id: c });

test('drawQuestions: 10 questions, every concept covered, unseen first, no repeats', () => {
  for (let run = 0; run < 20; run += 1) {
    const seen = new Set(['C1-0', 'C1-1', 'C1-2', 'C2-0']);
    const picked = drawQuestions(pool, { seenIds: seen, size: 10 });
    assert.equal(picked.length, 10);
    assert.equal(new Set(picked.map((q) => q.id)).size, 10);
    assert.equal(new Set(picked.map((q) => q.concept_id)).size, 4);
    assert.ok(picked.every((q) => !seen.has(q.id)), 'enough unseen questions exist, so none are repeated');
  }
});

test('drawQuestions: falls back to seen questions when the pool runs short', () => {
  const small = pool.slice(0, 6);
  const picked = drawQuestions(small, { seenIds: new Set(small.map((q) => q.id)), size: 10 });
  assert.equal(picked.length, 6);
});

test('gradeAttempt: shuffled order, score, pass mark, weak concepts and lessons to relearn', () => {
  const q = (id, concept, lesson) => ({ id, concept_id: concept, lesson_id: lesson, stem: id, options: ['right', 'w1', 'w2', 'w3'], correct_option_text: 'right', explanation: 'e' });
  const qs = Array.from({ length: 10 }, (_, i) => q(`q${i}`, i < 8 ? 'C1' : 'C2', i < 8 ? 'L1' : 'L2'));
  const attemptQuestions = qs.map((x) => ({ question_id: x.id, options_order: [2, 0, 3, 1] })); // "right" shown at index 1
  const byId = new Map(qs.map((x) => [x.id, x]));
  const allRight = Object.fromEntries(qs.map((x) => [x.id, 1]));
  const pass = gradeAttempt(attemptQuestions, allRight, byId);
  assert.equal(pass.score, 100);
  assert.equal(pass.passed, true);

  const twoWrong = { ...allRight, q8: 0, q9: null }; // one wrong, one unanswered
  const r = gradeAttempt(attemptQuestions, twoWrong, byId);
  assert.equal(r.score, 80);
  assert.equal(r.passed, true, '80% meets the 80% pass mark');
  assert.deepEqual(r.weakConcepts, ['C2']);
  assert.deepEqual(r.relearnLessons, ['L2']);

  const threeWrong = gradeAttempt(attemptQuestions, { ...twoWrong, q0: 3 }, byId);
  assert.equal(threeWrong.score, 70);
  assert.equal(threeWrong.passed, false);
  assert.deepEqual(threeWrong.relearnLessons.sort(), ['L1', 'L2']);
});
