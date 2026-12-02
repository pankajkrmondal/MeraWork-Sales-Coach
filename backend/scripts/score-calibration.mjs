// Scorer calibration and variance check (Road-Map doc 09 step 6.2, doc 08
// section 5 "Evaluator calibration"). Scores the simulated calibration
// transcripts in evals/results/roleplay/<date>/ with the real scorer
// (services/scoring/evaluation.service.js) and writes, per transcript, the AI
// scores of every run, the median, the run-to-run spread and, where the Markdown
// score tables are filled in, the difference from the human scores (a sales
// lead's where present, otherwise the average of the two team scorers).
// Nothing is stored in the database.
// Usage: npm run eval:scoring [-- --dir evals/results/roleplay/2026-12-02]
//        [-- --route practice|certification] [-- --runs 3] [-- --only cert-ceo-smb-practice-weak] [-- --dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import config from '../src/config/index.js';
import { aggregateRuns, scoreOnce, scoringInput } from '../src/services/scoring/evaluation.service.js';
import { combinationHash } from '../src/services/roleplay/persona.service.js';
import { loadProductData } from '../src/services/products/productData.js';
import { assertBalanceAboveFloor, runPool } from '../src/utils/bulkJob.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const slug = arg('product') || 'merawork';
const route = arg('route') === 'certification' ? 'certification' : 'practice';
const runsWanted = Number(arg('runs')) || (route === 'certification' ? 3 : 1);
const only = arg('only');
const dryRun = args.includes('--dry-run');
const EST_PER_RUN = { practice: 0.01, certification: 0.05 };

function latestDir() {
  const base = path.join(ROOT, 'evals/results/roleplay');
  const dirs = fs.readdirSync(base).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (!dirs.length) throw new Error('No transcripts in evals/results/roleplay (run npm run sim:roleplay).');
  return path.join(base, dirs.at(-1));
}

/** Turns, outcome and human scores from a transcript written by scripts/roleplay-sim.mjs. */
function parseTranscript(md) {
  const turns = [];
  const human = {};
  for (const line of md.split(/\r?\n/)) {
    const t = line.match(/^\| (\d+) \| (Salesperson|Buyer) \| (.*) \| (\w*) \|\s*$/);
    if (t) {
      turns.push({
        turn_index: Number(t[1]) - 1,
        speaker: t[2] === 'Salesperson' ? 'learner' : 'counterpart',
        content: t[3].replace(/\\\|/g, '|'),
        meta: t[4] ? { stage: t[4] } : {},
      });
      continue;
    }
    const h = line.match(/^\| ([A-Za-z ]+) \|\s*([\d.]*)\s*\|\s*([\d.]*)\s*\|\s*([\d.]*)\s*\|\s*$/);
    if (h && h[1].trim() !== 'Dimension') {
      const [s1, s2, lead] = [h[2], h[3], h[4]].map((v) => (v === '' ? null : Number(v)));
      human[h[1].trim()] = { s1, s2, lead };
    }
  }
  const outcome = md.match(/Outcome: \*\*(\w+)\*\*/)?.[1] || 'learner_ended';
  return { turns, outcome, human };
}

function humanReference(h) {
  if (!h) return null;
  if (Number.isFinite(h.lead)) return { score: h.lead, from: 'sales lead' };
  const team = [h.s1, h.s2].filter(Number.isFinite);
  return team.length ? { score: team.reduce((a, b) => a + b, 0) / team.length, from: team.length === 2 ? 'team average' : 'one team scorer' } : null;
}

await connectDatabase();
try {
  const dir = arg('dir') ? path.resolve(ROOT, arg('dir')) : latestDir();
  const summaries = fs.readdirSync(dir).filter((f) => /^summary-.*\.json$/.test(f))
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const items = summaries
    .map((s) => ({ ...s, name: path.basename(s.file, '.md'), path: path.join(dir, path.basename(s.file.replace(/\\/g, '/'))) }))
    .filter((s) => fs.existsSync(s.path) && (!only || s.name === only));

  const product = await prisma.products.findFirstOrThrow({ where: { slug } });
  const program = await prisma.programs.findFirstOrThrow({
    where: { product_id: product.id, type: 'sales' },
    include: { product: true, rubric_dimensions: { orderBy: { sort_order: 'asc' } } },
  });
  const presets = loadProductData(slug, 'personas', []);
  const estimate = items.length * runsWanted * EST_PER_RUN[route];
  console.log(`${items.length} transcript(s) × ${runsWanted} run(s) on the ${route} scorer, about $${estimate.toFixed(2)}.`);
  if (dryRun || !items.length) process.exit(0);
  await assertBalanceAboveFloor(estimate);

  const scoringRoute = route === 'certification' ? 'score_certification' : 'score_practice';
  const { results, failures } = await runPool(items, async (item) => {
    const preset = presets.find((p) => p.key === item.key);
    const persona = await prisma.personas.findFirst({
      where: { program_id: program.id, combination_hash: combinationHash(program.id, preset), status: { in: ['draft', 'approved'] } },
      orderBy: { created_at: 'desc' },
    });
    if (!persona) throw new Error(`no persona for ${item.key}`);
    const parsed = parseTranscript(fs.readFileSync(item.path, 'utf8'));
    const session = { mode: route, end_reason: parsed.outcome, status: 'finished', turns: parsed.turns, persona: { ...persona, program } };
    const input = await scoringInput({ session, turnCap: config.limits.roleplayTurnCap });
    const runs = [await scoreOnce({ route: scoringRoute, input })];
    if (runsWanted > 1) {
      const rest = await Promise.all(Array.from({ length: runsWanted - 1 }, () => scoreOnce({ route: scoringRoute, input })));
      runs.push(...rest);
    }
    const agg = aggregateRuns(runs, input.dimensions);
    const dims = agg.dimensionScores.map((d) => {
      const ref = humanReference(parsed.human[d.name]);
      return { key: d.key, name: d.name, ai: d.score, runs: d.run_scores, human: ref?.score ?? null, human_from: ref?.from ?? null, diff: ref ? Math.round(d.score - ref.score) : null };
    });
    return {
      transcript: item.name,
      prompt_version: input.promptVersion,
      level: item.level,
      outcome: parsed.outcome,
      overall: agg.overall,
      run_overalls: runs.map((r) => r.overall),
      spread: Math.round(agg.spread * 10) / 10,
      unverified_quotes: runs.reduce((s, r) => s + r.unverified_quotes, 0),
      cost: runs.reduce((s, r) => s + r.costUsd, 0),
      dims,
      feedback: { summary: runs[agg.feedbackRun].summary, improvements: runs[agg.feedbackRun].improvements },
    };
  }, {
    concurrency: 3,
    maxErrorsInARow: 3,
    onDone: ({ item, value, error }) => {
      if (error) console.log(`❌ ${item.name}: ${error.message}`);
      else console.log(`✔ ${value.transcript}: overall ${value.overall} (runs ${value.run_overalls.join(', ')}; spread ${value.spread}) ${value.dims.map((d) => d.ai).join('/')} $${value.cost.toFixed(4)}`);
    },
  });

  const done = results.filter(Boolean).sort((a, b) => a.transcript.localeCompare(b.transcript));
  const compared = done.flatMap((r) => r.dims.filter((d) => d.diff !== null));
  const byDim = program.rubric_dimensions.map((d) => {
    const diffs = compared.filter((x) => x.key === d.key).map((x) => Math.abs(x.diff));
    return { name: d.name, n: diffs.length, meanAbsDiff: diffs.length ? Math.round((diffs.reduce((a, b) => a + b, 0) / diffs.length) * 10) / 10 : null, within10: diffs.filter((x) => x <= 10).length };
  });
  const maxSpread = done.length ? Math.max(...done.map((r) => r.spread)) : 0;
  const cost = done.reduce((s, r) => s + r.cost, 0);

  const outDir = path.join(ROOT, 'evals/results/scoring', new Date().toISOString().slice(0, 10));
  fs.mkdirSync(outDir, { recursive: true });
  const base = path.join(outDir, `scores-${route}-${runsWanted}run`);
  const promptVersion = done[0]?.prompt_version || '?';
  fs.writeFileSync(`${base}.json`, JSON.stringify({ route, runs: runsWanted, prompt_version: promptVersion, source: path.relative(ROOT, dir), byDim, maxSpread, cost, results: done }, null, 2));
  const md = [
    `# Scorer calibration: ${route} scorer, ${runsWanted} run(s) per transcript`,
    '',
    `Prompt \`${promptVersion}\` · transcripts \`${path.relative(ROOT, dir)}\` · cost $${cost.toFixed(4)} · largest run-to-run spread of the overall: ${maxSpread} points (single run is enough if ≤ 5, doc 09 step 6.2)`,
    '',
    '| Transcript | Level | Outcome | Overall | Runs | ' + program.rubric_dimensions.map((d) => d.name).join(' | ') + ' |',
    '| --- | --- | --- | --- | --- | ' + program.rubric_dimensions.map(() => '---').join(' | ') + ' |',
    ...done.map((r) => `| ${r.transcript} | ${r.level} | ${r.outcome} | ${r.overall} | ${r.run_overalls.join(', ')} | ${r.dims.map((d) => (d.human === null ? `${d.ai}` : `${d.ai} (human ${Math.round(d.human)})`)).join(' | ')} |`),
    '',
    compared.length
      ? `## Agreement with human scores\n\n| Dimension | Compared | Mean absolute difference | Within 10 points |\n| --- | --- | --- | --- |\n${byDim.map((d) => `| ${d.name} | ${d.n} | ${d.meanAbsDiff ?? '–'} | ${d.n ? `${d.within10}/${d.n}` : '–'} |`).join('\n')}`
      : '## Agreement with human scores\n\nNo human scores filled in yet: fill in the score tables in the transcripts and run this again.',
    '',
    '## Feedback (from the median run)',
    '',
    ...done.map((r) => `- **${r.transcript}**: ${r.feedback.summary}`),
  ].join('\n');
  fs.writeFileSync(`${base}.md`, md);
  console.log(`\n${done.length} scored, ${failures.length} failed, $${cost.toFixed(4)}. Largest spread ${maxSpread}. Written to ${path.relative(ROOT, base)}.md/.json`);
  if (failures.length) process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
