import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMarkerFilter, objectionsBlock, parseBuyerReply, personaBlock, toMessages } from '../../services/roleplay/buyer.js';
import { checkPersonaCard, combinationHash, normaliseSpec, pickCandidateObjections } from '../../services/roleplay/persona.service.js';
import { roleplayGates } from '../../services/roleplay/roleplay.service.js';
import { publicPersona } from '../../ai/schemas/persona.js';
import { systemMessage } from '../../ai/openrouter.js';

function streamThrough(chunks) {
  let out = '';
  const f = createMarkerFilter((t) => { out += t; });
  chunks.forEach((c) => f.push(c));
  f.flush();
  return out;
}

test('marker filter: the state line never reaches the learner, even when split across chunks', () => {
  assert.equal(streamThrough(['Sure, go on.', '\n[[stage=discovery; outcome=open]]']), 'Sure, go on.\n');
  assert.equal(streamThrough(['Sure', ', go on.\n[', '[stage=pitch; outcome=open]]']), 'Sure, go on.\n');
  assert.equal(streamThrough(['Price is [', '[', 'stage=close; outcome=next_step]]']), 'Price is ');
  // A single "[" that is not a marker is released
  assert.equal(streamThrough(['Look at [this', '] page']), 'Look at [this] page');
  assert.equal(streamThrough(['No marker at all [']), 'No marker at all [');
  // Prompt v2: the state line comes first and is dropped, however it is split
  assert.equal(streamThrough(['[[stage=pitch; outcome=open]]\nGo on, ', 'what does it cost?']), 'Go on, what does it cost?');
  assert.equal(streamThrough(['[', '[stage=cl', 'ose; outcome=next_step]', ']', '\n', 'Fine, set up the trial.']), 'Fine, set up the trial.');
  assert.equal(streamThrough(['\n[[stage=pitch; outcome=open]]']), '');
  assert.equal(streamThrough(['[laughs] Fair point.']), '[laughs] Fair point.');
});

test('parseBuyerReply: visible text, stage and outcome; unknown values fall back', () => {
  assert.deepEqual(parseBuyerReply('Fine, send the trial link.\n[[stage=close; outcome=next_step]]'), {
    reply: 'Fine, send the trial link.', stage: 'close', outcome: 'next_step', hasState: true,
  });
  assert.deepEqual(parseBuyerReply('Hmm, okay.'), { reply: 'Hmm, okay.', stage: null, outcome: 'open', hasState: false });
  assert.deepEqual(parseBuyerReply('[[stage=objections; outcome=open]]\nAnd my engineers?'), {
    reply: 'And my engineers?', stage: 'objections', outcome: 'open', hasState: true,
  });
  const odd = parseBuyerReply('Right. [[stage=negotiation; outcome=maybe]]');
  assert.equal(odd.stage, null);
  assert.equal(odd.outcome, 'open');
});

test('pickCandidateObjections: segment-tagged items first, spread across categories, short refs', () => {
  const lib = [
    { id: 'a', category: 'price', segment_tags: [] },
    { id: 'b', category: 'price', segment_tags: ['role:ceo'] },
    { id: 'c', category: 'privacy_trust', segment_tags: [] },
    { id: 'd', category: 'competitor', segment_tags: ['role:ceo', 'size:smbs'] },
    { id: 'e', category: 'price', segment_tags: [] },
    { id: 'f', category: 'adoption', segment_tags: [] },
  ];
  const picked = pickCandidateObjections(lib, ['role:ceo', 'size:smbs'], 4);
  assert.deepEqual(picked.map((p) => p.id), ['d', 'b', 'c', 'f']);
  assert.deepEqual(picked.map((p) => p.ref), ['O1', 'O2', 'O3', 'O4']);
  assert.equal(pickCandidateObjections(lib, [], 20).length, 6);
});

const card = {
  name: 'Ravi Menon', title: 'CEO',
  company: { name: 'Northwind Apps', industry: 'IT and Software', employees: 87, team_setup: 'Hybrid, Pune office', about: 'Builds apps.' },
  scenario_brief: 'You are meeting Ravi, who asked for a demo.',
  situation: 'Missed deadlines.', current_tools: 'Spreadsheets.',
  pains: ['p1'], goals: ['g1'], success_measures: ['m1'],
  budget_and_process: 'Decides alone.', personality: 'Brief.', company_facts: ['f1'],
  hidden_objections: [
    { objection_id: 'O1', raise_as: 'Is this spying?', when: 'early', satisfied_when: 'explains transparency' },
    { objection_id: 'O2', raise_as: 'Too pricey', when: 'after price', satisfied_when: 'links to ROI' },
    { objection_id: 'O9', raise_as: 'Invented', when: 'any', satisfied_when: 'x' },
    { objection_id: 'O1', raise_as: 'Again?', when: 'later', satisfied_when: 'x' },
    { objection_id: 'O3', raise_as: 'We use Hubstaff', when: 'mid', satisfied_when: 'contrasts fairly' },
  ],
  next_step_conditions: 'Discovery question, feature linked to pain, main objection answered.',
};
const candidates = new Map([
  ['O1', { id: 'lib-1', category: 'privacy_trust', objection: 'Spying?', response: 'Transparent by design.' }],
  ['O2', { id: 'lib-2', category: 'price', objection: 'Expensive', response: 'Saves hours.' }],
  ['O3', { id: 'lib-3', category: 'competitor', objection: 'Hubstaff', response: 'Fair contrast.' }],
]);

test('checkPersonaCard: keeps known objections with library snapshots, enforces head count', () => {
  const { card: clean, errors, dropped } = checkPersonaCard(card, { candidates, employees: 100 });
  assert.deepEqual(errors, []);
  assert.equal(clean.company.employees, 100);
  assert.deepEqual(clean.hidden_objections.map((o) => o.library.id), ['lib-1', 'lib-2', 'lib-3']);
  assert.equal(dropped.length, 2);
});

test('checkPersonaCard: too few objections or a discount amount are errors', () => {
  const few = checkPersonaCard({ ...card, hidden_objections: card.hidden_objections.slice(0, 2) }, { candidates, employees: 100 });
  assert.match(few.errors[0], /at least 3/);
  const discount = checkPersonaCard({ ...card, budget_and_process: 'Expects a 20% discount for annual billing.' }, { candidates, employees: 100 });
  assert.ok(discount.errors.includes('mentions a discount amount'));
  // Asking for a better deal without an amount is realistic and allowed
  const ask = checkPersonaCard({ ...card, budget_and_process: 'Will ask for a discount on yearly billing.' }, { candidates, employees: 100 });
  assert.deepEqual(ask.errors, []);
});

test('normaliseSpec and combinationHash: defaults by size, same combination → same hash', () => {
  assert.equal(normaliseSpec({ role: 'CEO', size: 'SMBs' }).employees, 100);
  assert.equal(normaliseSpec({ role: 'CHRO', size: 'Enterprise' }).employees, 1000);
  assert.equal(normaliseSpec({ role: 'COO' }).employees, 300);
  assert.throws(() => normaliseSpec({ industry: 'Finance' }), /role/);
  const a = combinationHash('p1', { role: 'CEO', industry: 'Finance', size: 'SMBs' });
  const b = combinationHash('p1', { industry: ' Finance ', role: 'CEO', size: 'SMBs', team: '' });
  assert.equal(a, b);
  assert.notEqual(a, combinationHash('p1', { role: 'CEO', industry: 'Insurance', size: 'SMBs' }));
});

test('roleplayGates: practice and certification open when every module is complete; admins always', () => {
  const partial = { modules: 15, modulesComplete: 14 };
  const full = { modules: 15, modulesComplete: 15 };
  assert.deepEqual(roleplayGates({ totals: partial }), { courseComplete: false, practiceOpen: false, certificationOpen: false, certRequired: 1 });
  assert.equal(roleplayGates({ totals: full }).certificationOpen, true);
  assert.equal(roleplayGates({ totals: partial, settings: { practice_requires_course: false } }).practiceOpen, true);
  assert.equal(roleplayGates({ totals: partial, admin: true }).certificationOpen, true);
  assert.equal(roleplayGates({ totals: { modules: 0, modulesComplete: 0 } }).courseComplete, false);
  assert.equal(roleplayGates({ totals: full, settings: { cert_required_personas: 2 } }).certRequired, 2);
});

test('the learner never sees hidden objections; the buyer prompt does', () => {
  const pub = publicPersona({ id: 'x', name: 'Ravi Menon', role: 'CEO', card: { ...card, hidden_objections: [] } });
  assert.equal(JSON.stringify(publicPersona({ id: 'x', role: 'CEO', card })).includes('Is this spying?'), false);
  assert.equal(pub.company.name, 'Northwind Apps');
  const { card: clean } = checkPersonaCard(card, { candidates, employees: 100 });
  assert.match(objectionsBlock(clean), /Is this spying\?[\s\S]*Transparent by design/);
  assert.match(personaBlock(clean), /Ravi Menon, CEO at Northwind Apps/);
  assert.deepEqual(toMessages([{ speaker: 'learner', content: 'Hi' }, { speaker: 'counterpart', content: 'Hello' }]).map((m) => m.role), ['user', 'assistant']);
});

test('systemMessage: prompt caching marker only for Anthropic models', () => {
  assert.equal(systemMessage('rules', 'anthropic/claude-haiku-5.5', true).content[0].cache_control.type, 'ephemeral');
  assert.equal(systemMessage('rules', 'openai/gpt-4.1-nano', true).content, 'rules');
  assert.equal(systemMessage('rules', 'anthropic/claude-haiku-5.5', false).content, 'rules');
});
