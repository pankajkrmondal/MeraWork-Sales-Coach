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

export async function disconnectRedis() {
  if (cacheClient) {
    await cacheClient.quit().catch(() => {});
    cacheClient = null;
  }
}
