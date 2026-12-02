// Shared by the eval scripts: reads the Markdown transcripts written by
// scripts/roleplay-sim.mjs (evals/results/roleplay/<date>/).
import fs from 'node:fs';
import path from 'node:path';

/** Turns, outcome and human scores from a transcript written by scripts/roleplay-sim.mjs. */
export function parseTranscript(md) {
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

/** The newest dated folder of simulated transcripts. */
export function latestTranscriptDir(root) {
  const base = path.join(root, 'evals/results/roleplay');
  const dirs = fs.readdirSync(base).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (!dirs.length) throw new Error('No transcripts in evals/results/roleplay (run npm run sim:roleplay).');
  return path.join(base, dirs.at(-1));
}

/** Every transcript listed in a folder's summary-*.json, with its name, persona key and path. */
export function listTranscripts(dir) {
  return fs.readdirSync(dir).filter((f) => /^summary-.*\.json$/.test(f))
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
    .map((s) => ({ ...s, name: path.basename(s.file, '.md'), path: path.join(dir, path.basename(s.file.replace(/\\/g, '/'))) }))
    .filter((s) => fs.existsSync(s.path));
}
