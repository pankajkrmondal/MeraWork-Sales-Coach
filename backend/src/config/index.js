import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

// NODE_ENV picks the env file: .env.development | .env.staging | .env.production.
// dotenv never overwrites variables that are already set, so real environment
// variables win, then the env-specific file, then a plain .env.
const NODE_ENV = (process.env.NODE_ENV || 'development').trim();
dotenv.config({ path: path.resolve(projectRoot, `.env.${NODE_ENV}`), quiet: true });
dotenv.config({ path: path.resolve(projectRoot, '.env'), quiet: true });

function env(name, fallback = '') {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value.trim();
}
function envInt(name, fallback) {
  const n = Number.parseInt(env(name, ''), 10);
  return Number.isFinite(n) ? n : fallback;
}
function envNum(name, fallback) {
  const n = Number.parseFloat(env(name, ''));
  return Number.isFinite(n) ? n : fallback;
}
function envBool(name, fallback) {
  const v = env(name, '').toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  return fallback;
}
function envList(name) {
  return env(name, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const isProd = NODE_ENV === 'production';

const config = {
  env: NODE_ENV,
  isProd,
  port: envInt('SC_PORT', 5100),
  trustProxy: envBool('SC_TRUST_PROXY', false),

  databaseUrl: env('SC_DATABASE_URL'),

  jwt: {
    secret: env('SC_JWT_SECRET', isProd ? '' : 'dev-only-secret-change-me'),
    expiresIn: env('SC_JWT_EXPIRES_IN', '8h'),
  },

  cors: {
    frontendUrl: env('SC_FRONTEND_URL', 'http://localhost:5174'),
  },

  redis: {
    host: env('SC_REDIS_HOST', '127.0.0.1'),
    port: envInt('SC_REDIS_PORT', 6379),
    password: env('SC_REDIS_PASSWORD') || undefined,
    // BullMQ queue prefix and cache key prefix, so nothing collides with the ATS
    prefix: env('SC_REDIS_PREFIX', 'sc'),
  },

  ai: {
    keyAlias: env('SC_AI_KEY_ALIAS', 'unset'),
    openrouter: {
      apiKey: env('SC_OPENROUTER_API_KEY'),
      baseUrl: env('SC_OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1'),
      timeoutMs: 120_000,
    },
    gemini: {
      apiKey: env('SC_GEMINI_API_KEY'),
      embeddingModel: env('SC_EMBEDDING_MODEL', 'gemini-embedding-001'),
      embeddingDims: envInt('SC_EMBEDDING_DIMS', 768),
    },
    // Same-tier fallback only: a tier never falls back to a dearer tier.
    models: {
      tier1: { primary: env('SC_MODEL_TIER1', 'anthropic/claude-haiku-5.5'), fallback: env('SC_MODEL_TIER1_FALLBACK', 'openai/gpt-4.1-nano') },
      tier2: { primary: env('SC_MODEL_TIER2', 'anthropic/claude-sonnet-5.5'), fallback: env('SC_MODEL_TIER2_FALLBACK') },
      tier3: { primary: env('SC_MODEL_TIER3', 'anthropic/claude-opus-5.5'), fallback: env('SC_MODEL_TIER3_FALLBACK') },
    },
    caps: {
      dailyUsd: envNum('SC_AI_DAILY_CAP_USD', 5),
      monthlyUsd: envNum('SC_AI_MONTHLY_CAP_USD', 30),
    },
    atsBalanceFloorUsd: envNum('SC_ATS_BALANCE_FLOOR_USD', 10),
    healthCheckStrict: envBool('SC_AI_HEALTHCHECK_STRICT', false),
  },

  // Per-user daily limits (doc 09, lever 9) and roleplay turn cap
  limits: {
    practiceRoleplaysPerDay: 10,
    certificationRoleplaysPerDay: 3,
    // New on-demand practice buyers per learner per day (a cached combination is free)
    practicePersonasPerDay: 5,
    assistantQuestionsPerDay: 60,
    // Salesperson messages per roleplay; the buyer's reply to the last one closes the call
    roleplayTurnCap: 12,
    // An unfinished roleplay older than this can no longer continue
    roleplaySessionHours: 2,
  },

  signup: {
    enabledDefault: envBool('SC_SIGNUP_ENABLED', true),
    otpTtlMinutes: 15,
    otpMaxAttempts: 5,
  },

  content: {
    sitemapUrl: env('SC_SOURCE_SITEMAP_URL', 'https://mera.work/sitemap.xml'),
    // Blog excluded by default (doc 11, section 3.2); the rest are robots.txt disallows or non-content
    defaultExcludePaths: ['/blog/', '/wp-admin/', '/forms-lab/', '/lp/', '/wp-json/', '/feed/'],
  },

  sync: {
    enabled: envBool('SC_SYNC_ENABLED', false),
    cron: env('SC_SYNC_CRON', '0 2 * * *'),
    timezone: 'Asia/Kolkata',
  },

  // Email through Microsoft Graph (Outlook), the same Azure app and sender
  // mailbox as the ATS (client-credentials flow, Mail.Send)
  email: {
    msTenantId: env('SC_MS_TENANT_ID'),
    msClientId: env('SC_MS_CLIENT_ID'),
    msClientSecret: env('SC_MS_CLIENT_SECRET'),
    sender: env('SC_MS_SENDER_EMAIL'),
    alertRecipients: envList('SC_ALERT_EMAILS'),
    // Non-production only: send every email to this address instead (doc 09 section 2.1)
    redirectTo: isProd ? '' : env('SC_EMAIL_REDIRECT_TO'),
  },

  seed: {
    adminEmails: envList('SC_SEED_ADMIN_EMAILS'),
    adminPassword: env('SC_SEED_ADMIN_PASSWORD'),
  },
};

// Fail fast on settings that must never fall back in production.
if (isProd) {
  const missing = [];
  if (!config.databaseUrl) missing.push('SC_DATABASE_URL');
  if (!config.jwt.secret) missing.push('SC_JWT_SECRET');
  if (missing.length) {
    throw new Error(`Missing required production settings: ${missing.join(', ')}`);
  }
}

export default config;
