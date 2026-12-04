import { Queue } from 'bullmq';
import config from '../config/index.js';
import { createRedisConnection } from '../config/redis.js';

export const QUEUES = Object.freeze({
  WEBSITE_SYNC: 'website-sync',
  INGEST: 'ingest', // chunk + embed sources
  GENERATE: 'generate', // course outline, lessons, question pool (bulk, Tier 3)
  ONBOARDING: 'onboarding', // G2: product setup steps run from Admin → Products
});

/** Defaults copied from the ATS resume queue: 3 attempts with exponential backoff. */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 1000 },
  removeOnFail: { age: 30 * 24 * 3600 },
};

const queues = new Map();

/** Queues are created on first use, so no Redis connection opens unless needed. */
export function getQueue(name) {
  if (!queues.has(name)) {
    queues.set(
      name,
      new Queue(name, {
        connection: createRedisConnection(`queue:${name}`),
        prefix: config.redis.prefix, // keeps Sales Coach keys apart from the ATS
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      }),
    );
  }
  return queues.get(name);
}

/** Worker processes connected to the generate queue; 0 means the worker is not running. */
export function countWorkers() {
  return getQueue(QUEUES.GENERATE).getWorkersCount();
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
