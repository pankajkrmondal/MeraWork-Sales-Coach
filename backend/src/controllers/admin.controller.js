import prisma from '../config/database.js';
import config from '../config/index.js';
import { USER_STATUS } from '../config/roles.js';
import { istPeriodStart } from '../utils/time.js';
import { getQueue, QUEUES } from '../queues/index.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';
import { reviewContentUpdate as reviewUpdate } from '../services/sync/syncChanges.service.js';
import { accessibleProductIds } from '../services/users/access.service.js';

/** AI cost page data: spend today and this month, by route, plus daily spend for the last 14 days (doc 09 step 6.4). */
export const aiUsage = catchAsync(async (req, res) => {
  const result = {};
  const daily = await prisma.$queryRaw`
    SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS day,
           SUM(cost_usd)::float AS cost_usd, COUNT(*)::int AS calls
    FROM ai_usage_log
    WHERE environment = ${config.env} AND created_at >= now() - interval '14 days'
    GROUP BY 1 ORDER BY 1`;
  result.daily = daily;
  for (const period of ['day', 'month']) {
    const since = istPeriodStart(period);
    const rows = await prisma.ai_usage_log.groupBy({
      by: ['route', 'model', 'status'],
      where: { environment: config.env, created_at: { gte: since } },
      _sum: { cost_usd: true, input_tokens: true, output_tokens: true, cached_tokens: true },
      _count: { _all: true },
    });
    result[period] = {
      since,
      totalUsd: rows.reduce((n, r) => n + Number(r._sum.cost_usd || 0), 0),
      capUsd: period === 'day' ? config.ai.caps.dailyUsd : config.ai.caps.monthlyUsd,
      byRoute: rows.map((r) => ({
        route: r.route,
        model: r.model,
        status: r.status,
        calls: r._count._all,
        costUsd: Number(r._sum.cost_usd || 0),
        inputTokens: r._sum.input_tokens || 0,
        outputTokens: r._sum.output_tokens || 0,
        cachedTokens: r._sum.cached_tokens || 0,
      })),
    };
  }
  res.json({ success: true, keyAlias: config.ai.keyAlias, environment: config.env, ...result });
});

/** "Re-sync now" button (doc 10 E2 fallback): queues a website sync for one product. */
export const runSyncNow = catchAsync(async (req, res) => {
  const product = await prisma.products.findFirst({ where: { id: req.params.productId, organization_id: req.user.organization_id } });
  if (!product) throw new AppError('Product not found.', 404);
  const job = await getQueue(QUEUES.WEBSITE_SYNC).add(
    'website-sync',
    { productId: product.id, initial: false, requestedBy: req.user.id },
    { jobId: `sync-${product.id}-${Date.now()}` },
  );
  res.status(202).json({ success: true, jobId: job.id });
});

/** Self-registered users waiting for approval. */
export const pendingUsers = catchAsync(async (req, res) => {
  const users = await prisma.users.findMany({
    where: { organization_id: req.user.organization_id, status: USER_STATUS.PENDING },
    select: { id: true, name: true, email: true, source: true, email_verified_at: true, created_at: true },
    orderBy: { created_at: 'asc' },
  });
  res.json({ success: true, users });
});

export const approveUser = catchAsync(async (req, res) => {
  const user = await prisma.users.findFirst({
    where: { id: req.params.userId, organization_id: req.user.organization_id },
  });
  if (!user) throw new AppError('User not found.', 404);
  if (user.status !== USER_STATUS.PENDING) throw new AppError('This user is not waiting for approval.', 409);
  if (user.source === 'self_signup' && !user.email_verified_at) {
    throw new AppError('This person has not verified their email yet.', 409);
  }
  await prisma.users.update({
    where: { id: user.id },
    data: { status: USER_STATUS.ACTIVE, approved_by: req.user.id, approved_at: new Date() },
  });
  res.json({ success: true });
});

/** Sign-up switch and which products are open (published) for sign-up and learning. */
export const signupSettings = catchAsync(async (req, res) => {
  const setting = await prisma.app_settings.findUnique({ where: { key: 'signup_enabled' } });
  const products = await prisma.products.findMany({
    where: { organization_id: req.user.organization_id },
    select: { id: true, name: true, status: true },
    orderBy: { name: 'asc' },
  });
  res.json({ success: true, enabled: setting ? setting.value === true : config.signup.enabledDefault, products });
});

export const updateSignupSetting = catchAsync(async (req, res) => {
  await prisma.app_settings.upsert({
    where: { key: 'signup_enabled' },
    create: { key: 'signup_enabled', value: req.body.enabled, updated_by: req.user.id },
    update: { value: req.body.enabled, updated_by: req.user.id },
  });
  res.json({ success: true, enabled: req.body.enabled });
});

/** Publishes or unpublishes a product: published products appear in the sign-up list. */
export const updateProductStatus = catchAsync(async (req, res) => {
  const product = await prisma.products.findFirst({ where: { id: req.params.productId, organization_id: req.user.organization_id } });
  if (!product) throw new AppError('Product not found.', 404);
  const updated = await prisma.products.update({ where: { id: product.id }, data: { status: req.body.status } });
  res.json({ success: true, product: { id: updated.id, name: updated.name, status: updated.status } });
});

/** Daily-sync approval queue, with the latest sync runs. */
export const contentUpdates = catchAsync(async (req, res) => {
  // Product managers see the updates of their assigned products only
  const productIds = await accessibleProductIds(req.user);
  const scope = { product_id: { in: productIds }, product: { organization_id: req.user.organization_id } };
  const [updates, runs, counts] = await Promise.all([
    prisma.content_updates.findMany({
      where: { ...scope, status: req.validated?.status || 'pending' },
      include: { product: { select: { name: true } } },
      orderBy: { created_at: 'desc' },
      take: 200,
    }),
    prisma.sync_runs.findMany({ where: { product_id: { in: productIds } }, orderBy: { started_at: 'desc' }, take: 10 }),
    prisma.content_updates.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
  ]);
  res.json({
    success: true,
    updates,
    runs,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
  });
});

/** Approve or reject one daily-sync item (doc 09 step 6.5). */
export const reviewContentUpdate = catchAsync(async (req, res) => {
  const result = await reviewUpdate({
    id: req.params.id,
    decision: req.body.decision,
    userId: req.user.id,
    organizationId: req.user.organization_id,
  });
  res.json({ success: true, ...result });
});
