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
import * as content from '../controllers/content.controller.js';
import * as course from '../controllers/course.controller.js';
import { OBJECTION_CATEGORIES } from '../ai/schemas/objectionLibrary.js';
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

// Content review: segment profiles and the objection library
router.get('/admin/products', ...superAdmin, content.listProducts);
router.get('/admin/products/:productId/segments', ...superAdmin, content.listSegments);
router.post('/admin/segments/:id/approve', ...superAdmin, content.approveSegment);

const objectionFilter = z.object({
  status: z.enum(['draft', 'approved', 'rejected']).optional(),
  category: z.enum(OBJECTION_CATEGORIES).optional(),
  group: z.string().max(50).optional(),
});
const objectionEdit = z
  .object({
    category: z.enum(OBJECTION_CATEGORIES),
    objection: z.string().trim().min(3).max(1000),
    response: z.string().trim().min(3).max(3000),
    proof_point: z.string().trim().max(2000).nullable(),
    competitor: z.string().trim().max(100).nullable(),
    segment_tags: z.array(z.string().max(100)).max(30),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const objectionReview = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  decision: z.enum(['approved', 'rejected']),
});
router.get('/admin/products/:productId/objections', ...superAdmin, validate(objectionFilter, 'query'), content.listObjections);
router.patch('/admin/objections/:id', ...superAdmin, validate(objectionEdit), content.updateObjection);
router.post('/admin/objections/review', ...superAdmin, validate(objectionReview), content.reviewObjections);

// Course: outline, lessons, publishing (doc 09 phase 2)
const moduleEdit = z
  .object({
    title: z.string().trim().min(2).max(200),
    summary: z.string().trim().max(2000),
    objectives: z.array(z.string().trim().min(2).max(500)).max(10),
    concepts: z.array(z.object({
      id: z.string().max(20).optional(),
      name: z.string().trim().min(2).max(200),
      description: z.string().trim().max(1000),
    })).min(1).max(12),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const lessonEdit = z
  .object({
    title: z.string().trim().min(2).max(200),
    focus: z.string().trim().max(2000),
    source_urls: z.array(z.string().url()).max(30),
    content_md: z.string().trim().min(20).max(60000),
    key_points: z.array(z.string().trim().min(2).max(500)).max(10),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const regenerateBody = z.object({ note: z.string().trim().max(2000).optional() });

router.get('/admin/products/:productId/course', ...superAdmin, course.getCourse);
router.post('/admin/programs/:programId/outline/generate', ...superAdmin, course.generateOutline);
router.post('/admin/programs/:programId/outline/approve', ...superAdmin, course.approveOutline);
router.patch('/admin/modules/:id', ...superAdmin, validate(moduleEdit), course.updateModule);
router.delete('/admin/modules/:id', ...superAdmin, course.deleteModule);
router.post('/admin/modules/:id/write-lessons', ...superAdmin, course.writeModuleLessons);
router.post('/admin/modules/:id/publish', ...superAdmin, course.publishModule);
router.patch('/admin/lessons/:id', ...superAdmin, validate(lessonEdit), course.updateLesson);
router.post('/admin/lessons/:id/regenerate', ...superAdmin, validate(regenerateBody), course.regenerateLesson);
router.post('/admin/lessons/:id/approve', ...superAdmin, course.approveLesson);
router.get('/admin/jobs/:jobId', ...superAdmin, course.getJob);

// Learner AI routes (assistant, quiz, roleplay) go here with
// [authenticate, requireActive] so pending sign-ups cannot use the AI.

export default router;
