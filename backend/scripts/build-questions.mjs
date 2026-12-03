// Question pool (Road-Map doc 09 steps 4.1–4.2): for every published module, Tier 3
// writes 8–10 questions per lesson (about 40 per module), Tier 1 checks each
// answer against its lesson, and near-duplicates are flagged. Questions stay
// "checked" or "flagged" until a SuperAdmin approves the pool in Admin → Course.
// Lessons that already have questions are skipped (flagged ones included, so a
// rerun never replaces a reviewer's work); unverified ones are only re-checked.
// So a run stopped by the daily cap resumes where it left off.
// Usage: npm run build:questions [-- --module 3] [-- --dry-run] [-- --force]
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { buildModulePool, poolCounts, questionsPerLesson } from '../src/services/quiz/questionPool.service.js';
import { assertBalanceAboveFloor } from '../src/utils/bulkJob.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const only = arg('module');
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');

await connectDatabase();
try {
  const modules = await prisma.modules.findMany({
    where: { status: 'published', ...(only ? { sort_order: Number(only) } : {}) },
    include: { lessons: { where: { status: 'approved' }, select: { id: true, content_md: true } } },
    orderBy: { sort_order: 'asc' },
  });
  if (!modules.length) throw new Error('No published module to write questions for.');

  if (dryRun) {
    let input = 0;
    let output = 0;
    let checkIn = 0;
    for (const m of modules) {
      const n = questionsPerLesson(m.lessons.length);
      for (const l of m.lessons) {
        const lessonTokens = Math.ceil(l.content_md.length / 4);
        input += lessonTokens + 1200; // prompt and concepts
        output += n * 170; // one question as JSON
        checkIn += lessonTokens + n * 120;
      }
      console.log(`${String(m.sort_order).padStart(2)}. ${m.title.padEnd(48)} ${m.lessons.length} lessons × ${n} = ${m.lessons.length * n} questions`);
    }
    const write = (input * 4 + output * 20) / 1e6; // Tier 3 list prices per 1M tokens
    const check = (checkIn * 0.1 + modules.length * 4 * 800 * 0.5) / 1e6; // Tier 1
    console.log(`\nWrite: ~${input} in + ~${output} out tokens ≈ $${write.toFixed(2)}; check ≈ $${check.toFixed(2)}; embeddings < $0.01`);
    process.exit(0);
  }

  const lessons = modules.reduce((n, m) => n + m.lessons.length, 0);
  await assertBalanceAboveFloor(0.06 * lessons);
  let total = 0;
  for (const m of modules) {
    console.log(`${m.sort_order}. ${m.title}`);
    try {
      const r = await buildModulePool({
        moduleId: m.id,
        force,
        onLesson: ({ step, skipped, error, written, dropped, checked, flagged, cost }) => {
          if (skipped) return console.log('   lesson already has its questions: skipped');
          if (error) return console.log(`   ❌ ${error}`);
          const what = step === 'check' ? 'unverified questions re-checked' : `${written} written${dropped ? ` (${dropped} dropped)` : ''}`;
          console.log(`   ${what}: ${checked} checked, ${flagged} flagged ($${cost.toFixed(4)})`);
        },
      });
      total += r.costUsd;
      if (r.failedLessons) process.exitCode = 1;
      const c = await poolCounts(m.id);
      console.log(`   pool: ${Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ')}${r.duplicatesFlagged ? `; ${r.duplicatesFlagged} near-duplicates flagged` : ''}`);
    } catch (err) {
      console.log(`   ❌ ${err.message}`);
      if (/spending limit|paused for today/i.test(err.message)) {
        console.log('\nDaily AI cap reached. Run again tomorrow; finished lessons are kept and skipped.');
        process.exitCode = 1;
        break;
      }
      process.exitCode = 1;
      if (/can't reach database|connection pool|terminated|ECONNRESET/i.test(err.message)) {
        console.log('\nConnection lost (database or AI provider). Run again when it is back; finished lessons are kept and skipped.');
        break;
      }
    }
  }
  console.log(`\nDone: $${total.toFixed(4)} spent.`);
} finally {
  await disconnectDatabase();
}
