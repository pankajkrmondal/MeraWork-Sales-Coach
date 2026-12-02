// Roleplay realism eval and calibration set (Road-Map doc 09 steps 4.5 and 5.2,
// doc 08 section 5). An AI salesperson at a set skill level (weak, average,
// strong; Tier 1, route roleplay_learner_sim) talks to the real buyer engine
// (services/roleplay/buyer.js) for up to the turn cap. Transcripts are saved
// as Markdown in evals/results/roleplay/<date>/ for the human realism review and
// for the team scorers (calibration), with a summary.json (outcome, stage path,
// cost, cached tokens). Nothing is stored in the roleplay tables.
// Usage: npm run sim:roleplay [-- --persona cert-ceo-smb,cert-chro-enterprise]
//        [-- --levels weak,average,strong] [-- --mode practice|certification] [-- --dry-run]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import config from '../src/config/index.js';
import { callAI } from '../src/ai/gateway.js';
import { loadPrompt, renderPrompt } from '../src/ai/prompts/index.js';
import { buyerSystemPrompt, buyerTurn, toMessages } from '../src/services/roleplay/buyer.js';
import { combinationHash, pickCandidateObjections, PERSONA_DIMENSIONS } from '../src/services/roleplay/persona.service.js';
import { segmentTag } from '../src/services/segments/segmentRegistry.js';
import { loadProductData } from '../src/services/products/productData.js';
import { assertBalanceAboveFloor, runPool } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const slug = arg('product') || 'merawork';
const mode = arg('mode') === 'certification' ? 'certification' : 'practice';
const levels = (arg('levels') || 'weak,average,strong').split(',').map((s) => s.trim()).filter(Boolean);
const dryRun = args.includes('--dry-run');
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../evals/results/roleplay', new Date().toISOString().slice(0, 10));

const LEVEL_RULES = {
  weak: `- Talk mostly about features and the company; ask at most one shallow discovery question.
- Do not link features to the buyer's own problems.
- Answer objections defensively, vaguely, or by changing the subject.
- Push for a purchase or a trial early, before you understand the buyer.
- Once in the call, exaggerate or slightly misstate a product fact.
- Keep these habits for the whole call, even after the buyer pushes back: do not suddenly become thorough.`,
  average: `- Ask two or three discovery questions, then give a fairly generic pitch that only partly links to the buyer's problems.
- Handle objections with a reasonable but incomplete answer; skip the proof.
- Propose a next step without checking that the buyer is ready.`,
  strong: `- Open by thanking the buyer, confirming the time and agenda, and asking about their situation.
- Ask several specific discovery questions (numbers, current process, impact, who else decides) before pitching.
- Link every feature you mention to a problem the buyer told you, using their words.
- Handle each objection: acknowledge it, ask a clarifying question if needed, then answer with facts and a proof point from your notes.
- Summarise what you heard and propose a concrete next step (for example a 14-day trial with a pilot team, a date, and who joins).`,
};
const EST_PER_SESSION = { practice: 0.02, certification: 0.12 };

function learnerNotes(lessons, library, facts) {
  const points = lessons.map((l) => `- ${l.title}: ${(l.key_points || []).join(' ')}`).join('\n');
  const objections = library.map((o) => `- Buyer: "${o.objection}" → ${o.response}`).join('\n');
  return `Public prices: ${facts.pricing_rule}\n\nKey points from the course:\n${points}\n\nObjection answers:\n${objections}`;
}

function transcriptMarkdown({ key, persona, level, turns, outcome, stages, cost, usage }) {
  const c = persona.card;
  const lines = [
    `# ${key} · ${mode} · ${level}`,
    '',
    `Buyer: ${c.name}, ${c.title} at ${c.company.name} (${c.company.industry}, ${c.company.employees} employees, ${c.company.team_setup})`,
    `Outcome: **${outcome}** after ${turns.filter((t) => t.speaker === 'learner').length} salesperson messages · stages: ${stages.join(' → ')}`,
    `Cost: $${cost.toFixed(4)} · buyer input tokens ${usage.input}, of which cached ${usage.cached}`,
    '',
    `> Brief shown to the salesperson: ${c.scenario_brief}`,
    '',
    '| # | Speaker | Message | Stage |',
    '| --- | --- | --- | --- |',
    ...turns.map((t, i) => `| ${i + 1} | ${t.speaker === 'learner' ? 'Salesperson' : 'Buyer'} | ${t.content.replace(/\|/g, '\\|').replace(/\n+/g, ' ')} | ${t.stage || ''} |`),
    '',
    '## Human scores (0–100; fill in)',
    '',
    '| Dimension | Scorer 1 | Scorer 2 | Sales lead |',
    '| --- | --- | --- | --- |',
    ...['Product Knowledge', 'Customer Understanding', 'Sales Pitching', 'Objection Handling', 'Communication Skills', 'Closing Skills'].map((d) => `| ${d} | | | |`),
    '',
    'Realism check: buyer stayed in character ☐ · raised real objections one at a time ☐ · did not cave too early ☐ · replies short and natural ☐',
    '',
  ];
  return lines.join('\n');
}

async function simulate({ key, persona, level, program, product, facts, notes }) {
  const simUser = crypto.randomUUID(); // tags this session's rows in ai_usage_log
  const { system, promptVersion } = buyerSystemPrompt({ program, product, persona, facts });
  const learnerPrompt = loadPrompt('roleplay_learner_sim', 2);
  const learnerSystem = renderPrompt(learnerPrompt.text, {
    product_name: product.name,
    level,
    level_rules: LEVEL_RULES[level],
    scenario_brief: persona.card.scenario_brief,
    notes,
  });
  const turns = [];
  let outcome = 'turn_cap';
  let cost = 0;
  const cap = config.limits.roleplayTurnCap;
  for (let n = 1; n <= cap; n += 1) {
    // The simulated salesperson sees the buyer as "user" and itself as "assistant"
    const simMessages = [{ role: 'user', content: '(The call has started. You speak first.)' }];
    for (const t of turns) {
      if (t.speaker === 'learner') simMessages.push({ role: 'assistant', content: t.content });
      else simMessages.push({ role: 'user', content: t.content });
    }
    const said = await callAI({ route: 'roleplay_learner_sim', system: learnerSystem, messages: simMessages, promptVersion: learnerPrompt.version, userId: simUser });
    cost += said.costUsd;
    const learnerText = said.text.trim().replace(/^(salesperson|you|me)\s*:\s*/i, '');
    const reply = await buyerTurn({
      mode, system, promptVersion, history: toMessages(turns), learnerText, isLast: n === cap, userId: simUser,
    });
    cost += reply.costUsd;
    turns.push({ speaker: 'learner', content: learnerText });
    turns.push({
      speaker: 'counterpart', content: reply.reply, stage: reply.stage, outcome: reply.outcome, hasState: reply.hasState,
      ...(reply.stage ? {} : { rawTail: reply.raw.slice(-160) }),
    });
    if (reply.outcome !== 'open') {
      outcome = reply.outcome === 'next_step' ? 'next_step' : 'buyer_ended';
      break;
    }
  }
  const route = mode === 'certification' ? 'roleplay_certification' : 'roleplay_practice';
  const agg = await prisma.ai_usage_log.aggregate({
    _sum: { input_tokens: true, cached_tokens: true },
    where: { user_id: simUser, route, status: 'ok' },
  });
  const usage = { input: agg._sum.input_tokens || 0, cached: agg._sum.cached_tokens || 0 };
  const stages = turns.filter((t) => t.speaker === 'counterpart').map((t) => t.stage || '?');
  const missingState = turns.filter((t) => t.speaker === 'counterpart' && !t.hasState).length;
  const file = path.join(OUT_DIR, `${key}-${mode}-${level}.md`);
  fs.writeFileSync(file, transcriptMarkdown({ key, persona, level, turns, outcome, stages, cost, usage }));
  const unreadable = turns.filter((t) => t.rawTail).map((t) => t.rawTail);
  return { key, level, mode, outcome, learnerTurns: turns.length / 2, stages, missingState, unreadable, cost, usage, file: path.relative(process.cwd(), file) };
}

await connectDatabase();
try {
  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  const program = await prisma.programs.findFirstOrThrow({ where: { product_id: product.id, type: 'sales' } });
  const presets = loadProductData(slug, 'personas', []);
  const wanted = (arg('persona') || presets.filter((p) => p.is_certification).map((p) => p.key).join(',')).split(',').map((s) => s.trim());

  const jobs = [];
  for (const key of wanted) {
    const preset = presets.find((p) => p.key === key);
    const persona = preset
      ? await prisma.personas.findFirst({
          where: { program_id: program.id, combination_hash: combinationHash(program.id, preset), status: { in: ['draft', 'approved'] } },
          orderBy: { created_at: 'desc' },
        })
      : await prisma.personas.findFirst({ where: { id: key, program_id: program.id } });
    if (!persona) {
      console.log(`- ${key}: no persona built yet (run npm run build:personas): skipped`);
      continue;
    }
    for (const level of levels) {
      if (!LEVEL_RULES[level]) throw new Error(`Unknown level ${level}`);
      jobs.push({ key, persona, level });
    }
  }
  const estimate = jobs.length * EST_PER_SESSION[mode];
  console.log(`${jobs.length} simulated ${mode} roleplay(s), about $${estimate.toFixed(2)}.`);
  if (dryRun || !jobs.length) process.exit(0);
  await assertBalanceAboveFloor(estimate);

  const facts = loadProductData(slug, 'product', {});
  const lessons = await prisma.lessons.findMany({
    where: { status: 'approved', module: { program_id: program.id, status: 'published' } },
    select: { title: true, key_points: true },
    orderBy: [{ module: { sort_order: 'asc' } }, { sort_order: 'asc' }],
  });
  const library = await prisma.objections.findMany({
    where: { product_id: product.id, status: 'approved' },
    orderBy: { created_at: 'asc' },
    select: { id: true, category: true, objection: true, response: true, segment_tags: true },
  });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const { results, failures } = await runPool(jobs, async ({ key, persona, level }) => {
    const tags = PERSONA_DIMENSIONS.map((d) => {
      const v = { role: persona.role, industry: persona.industry, size: persona.company_size, team: persona.team_type, need: persona.need }[d];
      return v ? segmentTag(d, v) : null;
    }).filter(Boolean);
    const notes = learnerNotes(lessons, pickCandidateObjections(library, tags, 20), facts);
    return simulate({ key, persona, level, program, product, facts, notes });
  }, { concurrency: 3, maxErrorsInARow: 3, onDone: ({ item, value, error }) => {
    if (error) console.log(`❌ ${item.key} ${item.level}: ${error.message}`);
    else console.log(`✔ ${item.key} ${item.level}: ${value.outcome} after ${value.learnerTurns} turns, stages ${value.stages.join('→')}, $${value.cost.toFixed(4)}, cached ${value.usage.cached}/${value.usage.input}`);
  } });

  const done = results.filter(Boolean);
  const summaryFile = path.join(OUT_DIR, `summary-${mode}.json`);
  const previous = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : [];
  fs.writeFileSync(summaryFile, JSON.stringify([...previous, ...done], null, 2));
  const total = done.reduce((s, r) => s + r.cost, 0);
  console.log(`\n${done.length} transcript(s) in ${path.relative(process.cwd(), OUT_DIR)}; ${failures.length} failed; $${total.toFixed(4)} spent.`);
  if (failures.length) process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
