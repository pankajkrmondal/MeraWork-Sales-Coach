import prisma from '../config/database.js';
import config from '../config/index.js';
import logger from '../config/logger.js';
import { BudgetExceededError } from './errors.js';
import { getRemainingCreditUsd } from './openrouter.js';
import { istPeriodStart as periodStart } from '../utils/time.js';

async function spendSince(since, route = null) {
  const where = { environment: config.env, created_at: { gte: since } };
  if (route) where.route = route;
  const agg = await prisma.ai_usage_log.aggregate({ _sum: { cost_usd: true }, where });
  return Number(agg._sum.cost_usd || 0);
}

async function capOverrides(route) {
  const rows = await prisma.ai_budget.findMany({
    where: {
      OR: [
        { scope: 'environment', scope_key: 'all' },
        { scope: 'route', scope_key: route },
      ],
    },
  });
  return rows;
}

// Short in-memory cache so a burst of calls does not query the log every time
let cached = { at: 0, key: '', result: null };
const CACHE_MS = 15_000;

/**
 * Throws BudgetExceededError when today's or this month's spend in this
 * environment (or for this route) has reached its cap.
 */
export async function assertWithinBudget(route) {
  const cacheKey = `${config.env}:${route}`;
  if (cached.key === cacheKey && Date.now() - cached.at < CACHE_MS && cached.result === 'ok') return;

  const caps = { day: config.ai.caps.dailyUsd, month: config.ai.caps.monthlyUsd };
  const routeCaps = {};
  for (const row of await capOverrides(route)) {
    if (row.scope === 'environment') caps[row.period] = Number(row.cap_usd);
    else routeCaps[row.period] = Number(row.cap_usd);
  }

  for (const period of ['day', 'month']) {
    const since = periodStart(period);
    const spent = await spendSince(since);
    if (spent >= caps[period]) {
      logger.warn('AI budget reached', { period, spent, cap: caps[period], route });
      throw new BudgetExceededError();
    }
    if (routeCaps[period] !== undefined) {
      const routeSpent = await spendSince(since, route);
      if (routeSpent >= routeCaps[period]) {
        logger.warn('AI route budget reached', { period, route, spent: routeSpent, cap: routeCaps[period] });
        throw new BudgetExceededError();
      }
    }
  }
  cached = { at: Date.now(), key: cacheKey, result: 'ok' };
}

/**
 * Bulk-job guard (course build, question pool, email mining): refuses to start
 * unless the shared OpenRouter credit covers the estimate AND leaves the ATS floor.
 */
export async function assertBalanceForBulkJob(estimatedUsd) {
  const remaining = await getRemainingCreditUsd();
  const needed = estimatedUsd + config.ai.atsBalanceFloorUsd;
  if (remaining < needed) {
    throw new BudgetExceededError(
      `Not enough OpenRouter credit: $${remaining.toFixed(2)} left, need $${estimatedUsd.toFixed(2)} for this job plus the $${config.ai.atsBalanceFloorUsd} ATS floor.`,
    );
  }
  return remaining;
}
