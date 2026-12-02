import AppError from '../utils/AppError.js';
import { getQueue } from './index.js';

const QUEUE_TIMEOUT_MS = 5000;
const UNAVAILABLE = 'The background job queue is not available. Check that Redis and the worker (npm run worker) are running.';

/** Any Redis failure (refused, closed or slow connection) becomes a clear 503. */
function withTimeout(promise) {
  let timer;
  return Promise.race([
    promise.catch((err) => {
      const e = new AppError(UNAVAILABLE, 503);
      e.cause = err;
      throw e;
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new AppError(UNAVAILABLE, 503)), QUEUE_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Adds a job, failing fast with a clear 503 when Redis is unreachable instead of
 * hanging the request while ioredis retries.
 */
export async function enqueue(queueName, jobName, data, opts = {}) {
  const job = await withTimeout(getQueue(queueName).add(jobName, data, opts));
  return job.id;
}

/** State of a job for the admin screen: waiting | active | completed | failed | unknown. */
export async function jobStatus(queueName, jobId) {
  const job = await withTimeout(getQueue(queueName).getJob(jobId));
  if (!job) return { id: jobId, state: 'unknown' };
  return {
    id: job.id,
    name: job.name,
    state: await withTimeout(job.getState()),
    result: job.returnvalue ?? null,
    error: job.failedReason || null,
    finishedAt: job.finishedOn ? new Date(job.finishedOn) : null,
  };
}
