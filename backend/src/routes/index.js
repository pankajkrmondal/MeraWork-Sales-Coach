import { Router } from 'express';
import { z } from 'zod';
import prisma from '../config/database.js';
import config from '../config/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { loginLimiter, signupLimiter } from '../middleware/rateLimits.js';
import { ROLES } from '../config/roles.js';
import * as auth from '../controllers/auth.controller.js';
import * as admin from '../controllers/admin.controller.js';
import { verifyCertificate } from '../controllers/verify.controller.js';

const router = Router();

// ── Health ────────────────────────────────────────────────────────────
router.get('/health', async (req, res) => {
  let database = 'ok';
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    database = 'error';
  }
  res.status(database === 'ok' ? 200 : 503).json({ status: database === 'ok' ? 'ok' : 'degraded', database, env: config.env });
});

// ── Auth ──────────────────────────────────────────────────────────────
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
router.post('/auth/login', loginLimiter, validate(loginSchema), auth.login);
router.get('/auth/me', authenticate, auth.me);
router.post('/auth/register', signupLimiter, auth.register);
router.post('/auth/verify-email', signupLimiter, auth.verifyEmail);

// ── Public certificate verification (QR code) ─────────────────────────
router.get('/verify/:code', verifyCertificate);

// ── SuperAdmin ────────────────────────────────────────────────────────
const superAdmin = [authenticate, requireRole(ROLES.SUPER_ADMIN)];
router.get('/admin/ai/usage', ...superAdmin, admin.aiUsage);
router.post('/admin/products/:productId/sync', ...superAdmin, admin.runSyncNow);
router.get('/admin/users/pending', ...superAdmin, admin.pendingUsers);
router.post('/admin/users/:userId/approve', ...superAdmin, admin.approveUser);
router.get('/admin/content-updates', ...superAdmin, admin.contentUpdates);

// Learner AI routes (assistant, quiz, roleplay) go here with
// [authenticate, requireActive] so pending sign-ups cannot use the AI.

export default router;
