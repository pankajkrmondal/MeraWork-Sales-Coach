/**
 * PM2 ecosystem config for the Sales Coach backend.
 *
 * Same layout as PEA and the ATS, so the same deploy steps apply. Sales Coach
 * runs TWO processes per environment:
 *   - backend : the API (src/server.js). Also runs the daily website-sync cron,
 *               so it must stay at 1 instance in fork mode.
 *   - worker  : the BullMQ worker (src/workers/index.js) that runs course
 *               generation, ingestion and sync jobs from Redis.
 *
 * The app loads `.env.<NODE_ENV>` itself (src/config/index.js), so PM2 only
 * sets NODE_ENV. `cwd` is this file's folder, so start PM2 from inside the
 * deployed backend folder (e.g. /var/www/html/<project>/backend).
 *
 * NOTE: .cjs because the package is "type": "module".
 *
 * PORTS (set SC_PORT in the env file): 5000/5001 = ATS, 5002/5003 = PEA.
 * Sales Coach uses 5100 for staging and 5101 for production. Starting on a
 * port that is already taken fails with EADDRINUSE.
 *
 * Usage:
 *   Local      : pm2 start ecosystem.config.cjs --only "sales-coach-local-backend,sales-coach-local-worker"
 *   Staging    : pm2 start ecosystem.config.cjs --only "sales-coach-staging-backend,sales-coach-staging-worker"
 *   Production : pm2 start ecosystem.config.cjs --only "sales-coach-prod-backend,sales-coach-prod-worker"
 *
 *   pm2 save                                   # persist across reboots
 *   pm2 logs sales-coach-staging-backend
 *   pm2 reload sales-coach-staging-backend sales-coach-staging-worker
 */

const common = {
  cwd: __dirname,
  instances: 1,
  exec_mode: 'fork',
  autorestart: true,
  // Restart-loop protection: 10 crashes inside min_uptime and PM2 gives up
  // rather than thrashing.
  min_uptime: '10s',
  max_restarts: 10,
  time: true,
};

function backend(env, nodeEnv) {
  return {
    ...common,
    name: `sales-coach-${env}-backend`,
    script: 'src/server.js',
    max_memory_restart: '500M',
    env: { NODE_ENV: nodeEnv },
    // Leave time for server.js to close Redis, queues and Prisma on reload.
    kill_timeout: 12000,
    error_file: `logs/pm2-${env}-backend-error.log`,
    out_file: `logs/pm2-${env}-backend-out.log`,
  };
}

function worker(env, nodeEnv) {
  return {
    ...common,
    name: `sales-coach-${env}-worker`,
    script: 'src/workers/index.js',
    max_memory_restart: '700M',
    env: { NODE_ENV: nodeEnv },
    // worker.close() waits for the running job; course-outline calls can take minutes.
    kill_timeout: 60000,
    error_file: `logs/pm2-${env}-worker-error.log`,
    out_file: `logs/pm2-${env}-worker-out.log`,
  };
}

module.exports = {
  apps: [
    backend('local', 'development'),
    worker('local', 'development'),
    backend('staging', 'staging'),
    worker('staging', 'staging'),
    backend('prod', 'production'),
    worker('prod', 'production'),
  ],
};
