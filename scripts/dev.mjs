#!/usr/bin/env node
/**
 * Local development in one command: `npm run dev` in the sales-coach folder.
 *
 * Starts, in this order:
 *   redis  - only if nothing answers on SC_REDIS_HOST:SC_REDIS_PORT yet. On Windows it
 *            runs the bundled redis\redis-server.exe; elsewhere `redis-server` from PATH.
 *            A Redis that is already running (for example the ATS one) is reused: Sales
 *            Coach keys carry the SC_REDIS_PREFIX prefix, so the two never collide.
 *   api    - backend/src/server.js under nodemon (port SC_PORT, 5100)
 *   worker - backend/src/workers/index.js under nodemon (BullMQ jobs)
 *   web    - Vite dev server (port 5174)
 *
 * If the API or web port is already taken, that part is assumed to be running in
 * another terminal and is skipped. Ctrl+C stops everything this script started.
 * No extra dependencies: only Node built-ins.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = path.join(ROOT, 'backend');
const FRONTEND = path.join(ROOT, 'frontend');
const REDIS_DIR = path.join(ROOT, 'redis');
const IS_WIN = process.platform === 'win32';
const WEB_PORT = 5174;
const GRACE_MS = 15_000; // time children get to close cleanly before they are killed

const COLORS = { dev: 33, redis: 31, api: 32, worker: 35, web: 36 };
function log(name, line) {
  process.stdout.write(`\x1b[${COLORS[name] || 37}m[${name.padEnd(6)}]\x1b[0m ${line}\n`);
}

function fail(message) {
  log('dev', `\x1b[31m${message}\x1b[0m`);
  process.exit(1);
}

/** Minimal .env reader: the backend loads the file itself; this only needs ports and Redis. */
function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/**
 * Sends one inline Redis command (after AUTH when a password is set) and resolves
 * with the reply line, or null when nothing answers.
 */
function redisCommand({ host, port, password }, command, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let data = '';
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(value);
    };
    sock.setTimeout(timeoutMs, () => done(null));
    sock.on('error', () => done(null));
    sock.on('connect', () => sock.write(`${password ? `AUTH ${password}\r\n` : ''}${command}\r\n`));
    sock.on('data', (chunk) => {
      data += chunk;
      const lines = data.split('\r\n').filter(Boolean);
      if (lines.length >= (password ? 2 : 1)) done(lines[lines.length - 1]);
    });
    sock.on('close', () => done(data ? data.trim() : null));
  });
}

function portOpen(port, host) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    sock.setTimeout(500, () => { sock.destroy(); resolve(false); });
    sock.on('connect', () => { sock.destroy(); resolve(true); });
    sock.on('error', () => resolve(false));
  });
}
async function portInUse(port) {
  return (await portOpen(port, '127.0.0.1')) || (await portOpen(port, '::1'));
}

/** Prefixes every output line of a child with its name. */
function pipeLines(name, stream) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) log(name, line);
  });
  stream.on('end', () => { if (buf) log(name, buf); });
}

// ── Process bookkeeping ────────────────────────────────────────────────
const apps = new Map(); // name -> ChildProcess (api, worker, web)
let redisChild = null; // set only when this script started Redis
let redisCfg = null;
let stopping = false;
let exitCode = 0;

function forceKill(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (IS_WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

function startApp(name, args, cwd) {
  const child = spawn(process.execPath, args, {
    cwd,
    // Output is piped, so ask for colours explicitly, unless the user turned them off.
    env: process.env.NO_COLOR ? process.env : { ...process.env, FORCE_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  pipeLines(name, child.stdout);
  pipeLines(name, child.stderr);
  apps.set(name, child);
  child.on('exit', (code, signal) => {
    apps.delete(name);
    // On Ctrl+C the console signals every child at once, sometimes before our own
    // handler runs; wait a moment before treating an exit as a crash.
    setTimeout(() => {
      if (!stopping) {
        log('dev', `${name} stopped unexpectedly (${signal || `exit code ${code}`}); stopping the rest.`);
        shutdown(1, { graceful: false });
      } else if (apps.size === 0) {
        stopRedis();
      }
    }, 500);
  });
}

async function stopRedis() {
  if (redisChild && redisChild.exitCode === null) {
    log('redis', 'Stopping the Redis this script started (data is saved to redis\\dump.rdb).');
    await redisCommand(redisCfg, 'SHUTDOWN');
    const timer = setTimeout(() => forceKill(redisChild), 5000);
    await new Promise((r) => (redisChild.exitCode !== null ? r() : redisChild.once('exit', r)));
    clearTimeout(timer);
  }
  process.exit(exitCode);
}

function shutdown(code = 0, { graceful = true } = {}) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  if (apps.size === 0) {
    stopRedis();
    return;
  }
  log('dev', graceful ? 'Stopping API, worker and web…' : 'Stopping everything…');
  for (const child of apps.values()) {
    if (!graceful) forceKill(child);
    else if (!IS_WIN) child.kill('SIGINT'); // Windows already sent Ctrl+C to every child
  }
  // Anything still alive after the grace period is killed.
  setTimeout(() => {
    for (const child of apps.values()) forceKill(child);
  }, graceful ? GRACE_MS : 0).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
if (IS_WIN) process.on('SIGBREAK', () => shutdown(0));

// ── Redis ──────────────────────────────────────────────────────────────
async function ensureRedis(cfg, prefix) {
  const reply = await redisCommand(cfg, 'PING');
  if (reply === '+PONG') {
    log('redis', `Already running on ${cfg.host}:${cfg.port}; using it (Sales Coach keys start with "${prefix}:").`);
    return;
  }
  if (reply) fail(`Redis on ${cfg.host}:${cfg.port} answered "${reply}". Check SC_REDIS_PASSWORD in backend/.env.development.`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(cfg.host)) {
    fail(`Redis at ${cfg.host}:${cfg.port} is not reachable and is not on this machine, so it cannot be started here.`);
  }

  fs.mkdirSync(REDIS_DIR, { recursive: true });
  const cmd = IS_WIN ? path.join(REDIS_DIR, 'redis-server.exe') : 'redis-server';
  if (IS_WIN && !fs.existsSync(cmd)) fail(`Missing ${cmd}. Copy the redis folder from the repository.`);
  const args = IS_WIN
    ? ['redis.windows.conf', '--port', String(cfg.port)]
    : ['--port', String(cfg.port), '--bind', '127.0.0.1', '--dir', REDIS_DIR];
  if (cfg.password) args.push('--requirepass', cfg.password);

  log('redis', `Not running; starting ${IS_WIN ? 'redis\\redis-server.exe' : 'redis-server'} on port ${cfg.port}…`);
  redisChild = spawn(cmd, args, { cwd: REDIS_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  redisChild.on('error', (err) => {
    fail(err.code === 'ENOENT'
      ? 'redis-server was not found. Install Redis (macOS: brew install redis, Ubuntu: sudo apt install redis-server).'
      : `Redis could not start: ${err.message}`);
  });
  pipeLines('redis', redisChild.stdout);
  pipeLines('redis', redisChild.stderr);
  redisChild.on('exit', (code) => {
    setTimeout(() => {
      if (!stopping) {
        log('dev', `Redis stopped unexpectedly (exit code ${code}); stopping the rest.`);
        shutdown(1, { graceful: false });
      }
    }, 500);
  });

  for (let i = 0; i < 40; i += 1) {
    if ((await redisCommand(cfg, 'PING')) === '+PONG') {
      log('redis', `Ready on ${cfg.host}:${cfg.port}.`);
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  forceKill(redisChild);
  fail('Redis did not answer within 10 seconds.');
}

// ── Main ───────────────────────────────────────────────────────────────
const nodemon = path.join(BACKEND, 'node_modules', 'nodemon', 'bin', 'nodemon.js');
const vite = path.join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js');
if (!fs.existsSync(nodemon) || !fs.existsSync(vite)) fail('Dependencies are missing. Run "npm run setup" in the sales-coach folder first.');

const envFile = path.join(BACKEND, '.env.development');
if (!fs.existsSync(envFile)) fail('backend/.env.development is missing. Copy backend/.env.example to it and fill in the values.');
const env = readEnv(envFile);
redisCfg = {
  host: env.SC_REDIS_HOST || '127.0.0.1',
  port: Number(env.SC_REDIS_PORT || 6379),
  password: env.SC_REDIS_PASSWORD || '',
};

await ensureRedis(redisCfg, env.SC_REDIS_PREFIX || 'sc');

const apiPort = Number(env.SC_PORT || 5100);
if (await portInUse(apiPort)) log('dev', `Port ${apiPort} is in use: the API is already running elsewhere, not starting another.`);
else startApp('api', [nodemon, 'src/server.js'], BACKEND);

startApp('worker', [nodemon, 'src/workers/index.js'], BACKEND);

if (await portInUse(WEB_PORT)) log('dev', `Port ${WEB_PORT} is in use: the frontend is already running elsewhere, not starting another.`);
else startApp('web', [vite], FRONTEND);

log('dev', `Open http://localhost:${WEB_PORT} | API health http://localhost:${apiPort}/api/health | Ctrl+C stops everything`);
