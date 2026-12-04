import { Router } from 'express';
import { z } from 'zod';
import prisma from '../config/database.js';
import config from '../config/index.js';
import { pingRedis, withRedisTimeout } from '../config/redis.js';
import { countWorkers } from '../queues/index.js';
import { authenticate, requireActive, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { assistantLimiter, certificateLookupLimiter, loginLimiter, roleplayLimiter, signupLimiter, verifyLimiter } from '../middleware/rateLimits.js';
import * as learner from '../controllers/learner.controller.js';
import { ROLES } from '../config/roles.js';
import * as auth from '../controllers/auth.controller.js';
import * as admin from '../controllers/admin.controller.js';
import * as content from '../controllers/content.controller.js';
import * as course from '../controllers/course.controller.js';
import * as personas from '../controllers/persona.controller.js';
import * as roleplay from '../controllers/roleplay.controller.js';
import * as scoring from '../controllers/scoring.controller.js';
import { OBJECTION_CATEGORIES } from '../ai/schemas/objectionLibrary.js';
import { verifyCertificate } from '../controllers/verify.controller.js';

const router = Router();

// ── Health ────────────────────────────────────────────────────────────
// "ok" only when the database, Redis and at least one worker are up. HTTP 503 only
// when the database is down (nothing works then); without Redis or a worker, pages
// still load but background jobs do not run, so that is "degraded" with HTTP 200.
router.get('/health', async (req, res) => {
  const database = await prisma.$queryRaw`SELECT 1`.then(() => 'ok', () => 'error');
  let redis = 'error';
  let workers = null;
  try {
    await pingRedis();
    redis = 'ok';
    workers = await withRedisTimeout(countWorkers());
  } catch {
    // reported as redis: 'error' or workers: null
  }
  const healthy = database === 'ok' && redis === 'ok' && workers > 0;
  res.status(database === 'ok' ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', database, redis, workers, env: config.env });
});

// ── Auth ──────────────────────────────────────────────────────────────
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
router.post('/auth/login', loginLimiter, validate(loginSchema), auth.login);
router.get('/auth/me', authenticate, auth.me);
// Public sign-up (doc 09 step 3.3): rate-limited per IP
const registerSchema = z.object({
  name: z.string().trim().min(2).max(200),
  email: z.string().trim().email().max(255),
  password: z.string().min(8, 'Use at least 8 characters').max(200),
  productId: z.string().uuid(),
});
const verifySchema = z.object({ email: z.string().trim().email(), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
const resendSchema = z.object({ email: z.string().trim().email() });
router.get('/auth/signup-status', auth.signupStatus);
router.post('/auth/register', signupLimiter, validate(registerSchema), auth.register);
router.post('/auth/resend-code', signupLimiter, validate(resendSchema), auth.resendCode);
router.post('/auth/verify-email', verifyLimiter, validate(verifySchema), auth.verifyEmail);

// ── Public certificate verification (QR code) ─────────────────────────
router.get('/verify/:code', certificateLookupLimiter, verifyCertificate);

// ── SuperAdmin ────────────────────────────────────────────────────────
const superAdmin = [authenticate, requireRole(ROLES.SUPER_ADMIN)];
router.get('/admin/ai/usage', ...superAdmin, admin.aiUsage);
router.post('/admin/products/:productId/sync', ...superAdmin, admin.runSyncNow);
router.get('/admin/users/pending', ...superAdmin, admin.pendingUsers);
router.post('/admin/users/:userId/approve', ...superAdmin, admin.approveUser);
router.get('/admin/content-updates', ...superAdmin, validate(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'superseded']).optional() }), 'query'), admin.contentUpdates);
router.post('/admin/content-updates/:id/review', ...superAdmin, validate(z.object({ decision: z.enum(['approved', 'rejected']) })), admin.reviewContentUpdate);
router.get('/admin/settings/signup', ...superAdmin, admin.signupSettings);
router.put('/admin/settings/signup', ...superAdmin, validate(z.object({ enabled: z.boolean() })), admin.updateSignupSetting);
router.patch('/admin/products/:productId/status', ...superAdmin, validate(z.object({ status: z.enum(['draft', 'published']) })), admin.updateProductStatus);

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

// Lesson revisions: changing a lesson of a published module (live text stays until approved)
const revisionStart = z.object({
  origin: z.enum(['copy', 'ai']).default('copy'),
  note: z.string().trim().max(2000).optional(),
  contentUpdateId: z.string().uuid().optional(),
});
const revisionEdit = z
  .object({
    content_md: z.string().trim().min(20).max(60000),
    key_points: z.array(z.string().trim().min(2).max(500)).max(10),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
router.post('/admin/lessons/:id/revisions', ...superAdmin, validate(revisionStart), course.startRevision);
router.post('/admin/lessons/:id/questions/recheck', ...superAdmin, course.recheckLessonQuestions);
router.patch('/admin/lesson-revisions/:id', ...superAdmin, validate(revisionEdit), course.editRevision);
router.post('/admin/lesson-revisions/:id/approve', ...superAdmin, course.approveRevision);
router.post('/admin/lesson-revisions/:id/reject', ...superAdmin, course.rejectRevision);

// Question pool review (doc 09 steps 4.1–4.2)
const questionStatusFilter = z.object({ status: z.enum(['unverified', 'checked', 'flagged', 'verified', 'retired']).optional() });
const questionEdit = z
  .object({
    concept_id: z.string().max(50),
    difficulty: z.enum(['easy', 'medium', 'hard']),
    stem: z.string().trim().min(15).max(2000),
    options: z.array(z.string().trim().min(1).max(500)).min(2).max(4),
    correct_option_text: z.string().trim().min(1).max(500),
    explanation: z.string().trim().min(5).max(2000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
router.get('/admin/modules/:id/questions', ...superAdmin, validate(questionStatusFilter, 'query'), course.listQuestions);
router.post('/admin/modules/:id/questions/build', ...superAdmin, course.buildQuestions);
router.post('/admin/modules/:id/questions/approve', ...superAdmin, course.approveQuestions);
router.patch('/admin/questions/:id', ...superAdmin, validate(questionEdit), course.updateQuestion);
router.post('/admin/questions/:id/status', ...superAdmin, validate(z.object({ status: z.enum(['verified', 'retired']) })), course.setQuestionStatus);

// Personas and roleplay review (doc 09 step 5.1)
const adminSegment = z.string().trim().min(1).max(100);
const personaBuild = z.object({
  role: adminSegment,
  industry: adminSegment.nullish(),
  size: adminSegment.nullish(),
  team: adminSegment.nullish(),
  need: adminSegment.nullish(),
  employees: z.number().int().min(2).max(200000).nullish(),
  is_certification: z.boolean().default(false),
  note: z.string().trim().max(1000).nullish(),
});
const personaEdit = z
  .object({ card: z.record(z.string(), z.unknown()), is_certification: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const roleplaySettings = z
  .object({
    cert_required_personas: z.number().int().min(1).max(5),
    practice_requires_course: z.boolean(),
    // A sales lead confirmed the scoring: new certificates are no longer marked "Pilot" (doc 10 B14)
    scoring_confirmed: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
router.get('/admin/products/:productId/personas', ...superAdmin, personas.listPersonas);
router.post('/admin/products/:productId/personas', ...superAdmin, validate(personaBuild), personas.buildPersonaNow);
router.patch('/admin/products/:productId/roleplay-settings', ...superAdmin, validate(roleplaySettings), personas.updateRoleplaySettings);
router.get('/admin/products/:productId/roleplay-sessions', ...superAdmin, personas.listSessions);
router.patch('/admin/personas/:id', ...superAdmin, validate(personaEdit), personas.updatePersona);
router.post('/admin/personas/:id/status', ...superAdmin, validate(z.object({ status: z.enum(['approved', 'retired']) })), personas.setPersonaStatus);

// Certificates (doc 09 step 6.3): list and revoke
router.get('/admin/products/:productId/certificates', ...superAdmin, scoring.listCertificates);
router.post('/admin/certificates/:certificateId/revoke', ...superAdmin, scoring.revokeCertificate);

// ── Manager view (doc 09 step 6.4) ────────────────────────────────────
const reviewers = [authenticate, requireActive, requireRole(ROLES.SALES_MANAGER, ROLES.PRODUCT_ADMIN, ROLES.SUPER_ADMIN)];
router.get('/manager/programs', ...reviewers, scoring.programs);
router.get('/manager/programs/:programId/team', ...reviewers, scoring.team);
router.get('/manager/programs/:programId/learners/:userId', ...reviewers, scoring.learner);

// ── Learner portal (doc 09 phase 3) ───────────────────────────────────
// authenticate + requireActive: pending sign-ups cannot open lessons or use the AI
const learnerAuth = [authenticate, requireActive];
const askSchema = z.object({
  programId: z.string().uuid(),
  moduleId: z.string().uuid().nullish(),
  threadId: z.string().uuid().nullish(),
  question: z.string().trim().min(2, 'Type a question').max(1000, 'Keep the question under 1,000 characters'),
});
const feedbackSchema = z.object({
  target_type: z.enum(['answer', 'roleplay_turn']),
  target_id: z.string().uuid(),
  rating: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().trim().max(1000).optional(),
});
router.get('/learn/programs', ...learnerAuth, learner.listPrograms);
router.get('/learn/programs/:programId', ...learnerAuth, learner.getProgram);
router.get('/learn/lessons/:lessonId', ...learnerAuth, learner.getLesson);
router.post('/learn/lessons/:lessonId/complete', ...learnerAuth, learner.completeLesson);
router.get('/learn/assistant/status', ...learnerAuth, learner.assistantStatus);
router.post('/learn/assistant/ask', ...learnerAuth, assistantLimiter, validate(askSchema), learner.ask);
router.post('/feedback', ...learnerAuth, validate(feedbackSchema), learner.feedback);

// Module quiz (doc 09 step 4.3): no AI at runtime
const submitSchema = z.object({ answers: z.record(z.string().uuid(), z.number().int().min(0).max(3).nullable()) });
router.get('/learn/modules/:moduleId/quiz', ...learnerAuth, learner.quizOverview);
router.post('/learn/modules/:moduleId/quiz/attempts', ...learnerAuth, learner.startQuiz);
router.post('/learn/quiz/attempts/:attemptId/submit', ...learnerAuth, validate(submitSchema), learner.submitQuiz);

// AI buyer roleplay (doc 09 phase 5): practice on Tier 1, certification on Tier 2
const segmentName = z.string().trim().min(1).max(100);
const personaSpec = z.object({
  role: segmentName,
  industry: segmentName.nullish(),
  size: segmentName.nullish(),
  team: segmentName.nullish(),
  need: segmentName.nullish(),
});
const startRoleplaySchema = z.object({ personaId: z.string().uuid(), mode: z.enum(['practice', 'certification']) });
const turnSchema = z.object({ text: z.string().trim().min(1, 'Type your message').max(2000, 'Keep each message under 2,000 characters') });
router.get('/learn/programs/:programId/roleplay', ...learnerAuth, roleplay.hub);
router.post('/learn/programs/:programId/roleplay/personas', ...learnerAuth, assistantLimiter, validate(personaSpec), roleplay.createPersona);
router.post('/learn/roleplay/sessions', ...learnerAuth, validate(startRoleplaySchema), roleplay.startSession);
router.get('/learn/roleplay/sessions/:sessionId', ...learnerAuth, roleplay.getSession);
router.post('/learn/roleplay/sessions/:sessionId/turns', ...learnerAuth, roleplayLimiter, validate(turnSchema), roleplay.sendTurn);
router.post('/learn/roleplay/sessions/:sessionId/finish', ...learnerAuth, roleplay.finishSession);

// Scorecards, readiness and certificates (doc 09 phase 6)
router.get('/learn/roleplay/sessions/:sessionId/evaluation', ...learnerAuth, roleplay.getEvaluation);
router.post('/learn/roleplay/sessions/:sessionId/evaluation', ...learnerAuth, roleplayLimiter, roleplay.rescore);
router.get('/learn/programs/:programId/readiness', ...learnerAuth, scoring.myReadiness);
router.get('/learn/certificates/:certificateId/pdf', ...learnerAuth, scoring.certificateFile);

export default router;
