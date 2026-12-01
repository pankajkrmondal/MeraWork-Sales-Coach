/**
 * Background worker process: `npm run worker`.
 * Runs separately from the API so long AI jobs never slow down learners.
 */
import { Worker } from 'bullmq';
import config from '../config/index.js';
import logger from '../config/logger.js';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { createRedisConnection } from '../config/redis.js';
import { QUEUES } from '../queues/index.js';
import { syncWebsiteSources } from '../services/sync/websiteSync.service.js';
import { indexSource } from '../services/ingestion/indexSource.service.js';

await connectDatabase();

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
];

for (const w of workers) {
  w.on('completed', (job) => logger.info(`Job done: ${w.name}/${job.id}`));
  w.on('failed', (job, err) => logger.error(`Job failed: ${w.name}/${job?.id}`, { error: err.message }));
}
logger.info(`🏭 Worker running: ${workers.map((w) => w.name).join(', ')}`);

async function shutdown() {
  await Promise.all(workers.map((w) => w.close()));
  await disconnectDatabase().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
