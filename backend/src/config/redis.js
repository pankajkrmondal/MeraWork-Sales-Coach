import Redis from 'ioredis';
import config from './index.js';
import logger from './logger.js';

const baseOptions = {
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
  maxRetriesPerRequest: null, // required by BullMQ
  enableReadyCheck: true,
  lazyConnect: true,
  retryStrategy(times) {
    const delay = Math.min(times * 200, 5000);
    logger.warn(`Redis reconnecting, attempt ${times}, delay ${delay} ms`);
    return delay;
  },
};

/**
 * New Redis connection for BullMQ (Queue, Worker and QueueEvents each need their own).
 * Do not set ioredis keyPrefix here: BullMQ rejects it. Queues use `prefix` instead
 * (see queues/index.js), set to config.redis.prefix so keys never collide with the ATS.
 */
export function createRedisConnection(name = 'default') {
  const connection = new Redis(baseOptions);
  connection.on('connect', () => logger.info(`✅ Redis connected (${name})`));
  connection.on('error', (err) => logger.error(`Redis error (${name})`, { error: err.message }));
  return connection;
}

let cacheClient = null;
/** Shared connection for general caching; every key is prefixed with "sc:". */
export function getCacheClient() {
  if (!cacheClient) {
    cacheClient = new Redis({ ...baseOptions, keyPrefix: `${config.redis.prefix}:` });
    cacheClient.on('error', (err) => logger.error('Redis error (cache)', { error: err.message }));
  }
  return cacheClient;
}

/**
 * Rejects when `promise` takes longer than `ms`. Needed because ioredis (with
 * maxRetriesPerRequest: null, as BullMQ requires) waits forever while Redis is down.
 */
export function withRedisTimeout(promise, ms = 2000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Redis did not answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Resolves when Redis answers PING; rejects when it is down or slow. */
export async function pingRedis(ms = 2000) {
  await withRedisTimeout(getCacheClient().ping(), ms);
}

/** Startup log line for the API and the worker, so a missing Redis is obvious. */
export async function logRedisStatus(processName) {
  const where = `${config.redis.host}:${config.redis.port}`;
  try {
    await pingRedis(5000);
    logger.info(`✅ Redis reachable at ${where} (key prefix "${config.redis.prefix}")`);
    return true;
  } catch {
    logger.error(
      `❌ Redis is not reachable at ${where}. The ${processName} keeps retrying, but background jobs `
        + '(course generation, ingestion, website sync) fail until Redis runs. Locally, start the whole '
        + 'project with "npm run dev" in the sales-coach folder; on a server, run "sudo systemctl enable --now redis-server".',
    );
    return false;
  }
}

export async function disconnectRedis() {
  if (cacheClient) {
    await cacheClient.quit().catch(() => {});
    cacheClient = null;
  }
}
