import http from 'http';
import app from './app.js';
import config from './config/index.js';
import logger from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { disconnectRedis, logRedisStatus } from './config/redis.js';
import { checkConfiguredModels } from './ai/healthCheck.js';
import { startDailySyncJob, stopDailySyncJob } from './jobs/dailySync.js';
import { closeQueues } from './queues/index.js';

const server = http.createServer(app);

async function startServer() {
  try {
    await connectDatabase();
    // Queues need Redis; logins and learner pages do not, so a missing Redis is
    // logged loudly but does not stop the API.
    await logRedisStatus('API');

    // Configured AI models must exist on OpenRouter. Strict mode stops startup;
    // otherwise it logs an error and the app still starts.
    try {
      await checkConfiguredModels();
    } catch (err) {
      if (config.ai.healthCheckStrict) throw err;
      logger.error('AI model health check failed', { error: err.message });
    }

    // Daily website sync at 02:00 IST; self-gated by SC_SYNC_ENABLED
    startDailySyncJob();

    server.listen(config.port, () => {
      logger.info(`🚀 Sales Coach API on port ${config.port} [${config.env}]`);
      logger.info(`   Health: http://localhost:${config.port}/api/health`);
    });
  } catch (err) {
    logger.error('Failed to start server', { error: err.message });
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  }
}

async function shutdown(signal) {
  logger.info(`${signal} received, shutting down`);
  stopDailySyncJob();
  server.close(async () => {
    await closeQueues().catch(() => {});
    await disconnectRedis().catch(() => {});
    await disconnectDatabase().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection', { reason: reason instanceof Error ? reason.stack : String(reason) });
});

startServer();
