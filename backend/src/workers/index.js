/**
 * Background worker process: `npm run worker`.
 * Runs separately from the API so long AI jobs never slow down learners.
 */
import { Worker } from 'bullmq';
import config from '../config/index.js';
import logger from '../config/logger.js';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { createRedisConnection, disconnectRedis, logRedisStatus } from '../config/redis.js';
import { QUEUES } from '../queues/index.js';
import { syncWebsiteSources } from '../services/sync/websiteSync.service.js';
import { indexSource } from '../services/ingestion/indexSource.service.js';
import { generateCourseOutline } from '../services/course/outline.service.js';
import { writeLesson, writeModuleLessons } from '../services/course/lesson.service.js';
import { mapModuleChunks } from '../services/course/courseState.service.js';
import { rewriteRevisionWithAI } from '../services/course/lessonRevision.service.js';
import { buildModulePool } from '../services/quiz/questionPool.service.js';
import { runAcademyJob } from '../services/course/academy.service.js';
import { runOnboardingJob } from '../services/products/onboarding.service.js';

await connectDatabase();
// BullMQ keeps reconnecting, so the worker picks up jobs as soon as Redis is back.
await logRedisStatus('worker');

/** Course generation jobs queued from Admin → Course (doc 09 phase 2). */
async function runGenerateJob(job) {
  const { userId = null } = job.data;
  switch (job.name) {
    case 'course-outline':
      return generateCourseOutline({ programId: job.data.programId, userId });
    case 'module-lessons': {
      const result = await writeModuleLessons({ moduleId: job.data.moduleId, userId });
      await mapModuleChunks(job.data.moduleId);
      return result;
    }
    case 'question-pool':
      return buildModulePool({ moduleId: job.data.moduleId, userId, force: Boolean(job.data.force) });
    case 'lesson':
      return writeLesson({ lessonId: job.data.lessonId, note: job.data.note || '', regenerate: true, force: Boolean(job.data.force), userId });
    case 'lesson-revision':
      return rewriteRevisionWithAI({ revisionId: job.data.revisionId, userId });
    case 'academy':
      return runAcademyJob(job);
    default:
      throw new Error(`Unknown generate job: ${job.name}`);
  }
}

const workers = [
  new Worker(
    QUEUES.WEBSITE_SYNC,
    async (job) => syncWebsiteSources(job.data.productId, { initial: Boolean(job.data.initial) }),
    { connection: createRedisConnection('worker:sync'), prefix: config.redis.prefix, concurrency: 1 },
  ),
  new Worker(
    QUEUES.INGEST,
    async (job) => indexSource(job.data.sourceId),
    // Low concurrency: embeddings share the Gemini quota with the ATS
    { connection: createRedisConnection('worker:ingest'), prefix: config.redis.prefix, concurrency: 2 },
  ),
  new Worker(
    QUEUES.GENERATE,
    runGenerateJob,
    // One at a time: Tier 3 jobs are slow and costly; lockDuration covers a 7-minute outline call
    { connection: createRedisConnection('worker:generate'), prefix: config.redis.prefix, concurrency: 1, lockDuration: 10 * 60_000 },
  ),
  new Worker(
    QUEUES.ONBOARDING,
    runOnboardingJob,
    // G2: one product step at a time; a first website read can take many minutes
    { connection: createRedisConnection('worker:onboarding'), prefix: config.redis.prefix, concurrency: 1, lockDuration: 10 * 60_000 },
  ),
];

for (const w of workers) {
  w.on('completed', (job) => logger.info(`Job done: ${w.name}/${job.id}`));
  w.on('failed', (job, err) => logger.error(`Job failed: ${w.name}/${job?.id}`, { error: err.message }));
}
logger.info(`🏭 Worker running: ${workers.map((w) => w.name).join(', ')}`);

async function shutdown() {
  await Promise.all(workers.map((w) => w.close()));
  await disconnectRedis().catch(() => {});
  await disconnectDatabase().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
