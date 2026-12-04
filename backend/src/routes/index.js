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
import { ALL_ROLES, REVIEW_ROLES, ROLES } from '../config/roles.js';
import { scopeObjectionIds, scopeTo } from '../middleware/scope.js';
import * as auth from '../controllers/auth.controller.js';
import * as admin from '../controllers/admin.controller.js';
import * as users from '../controllers/users.controller.js';
import * as content from '../controllers/content.controller.js';
import * as products from '../controllers/products.controller.js';
import { SEGMENT_DIMENSIONS } from '../services/segments/segmentRegistry.js';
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

router.post('/auth/change-password', loginLimiter, authenticate, validate(z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(200),
  newPassword: z.string().min(8, 'Use at least 8 characters').max(200),
})), auth.changePassword);

// ── Admin access (G1, doc 13 section 6.6) ─────────────────────────────
// superAdmin:    platform settings, AI cost, companies
// orgAdmins:     users, teams, sign-up approvals (company admins: their own company)
// contentAdmins: content, course, personas, website updates, certificates; every route
//                that names a product item is also scoped to it (scopeTo), so product
//                managers reach only their assigned products
const signedIn = [authenticate, requireActive];
const superAdmin = [...signedIn, requireRole(ROLES.SUPER_ADMIN)];
const orgAdmins = [...signedIn, requireRole(ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN)];
const contentAdmins = [...signedIn, requireRole(ROLES.PRODUCT_MANAGER, ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN)];
const inProduct = [...contentAdmins, scopeTo('product', 'productId')];

router.get('/admin/ai/usage', ...superAdmin, admin.aiUsage);
router.post('/admin/products/:productId/sync', ...inProduct, admin.runSyncNow);
router.get('/admin/users/pending', ...orgAdmins, admin.pendingUsers);
router.post('/admin/users/:userId/approve', ...orgAdmins, admin.approveUser);
router.get('/admin/content-updates', ...contentAdmins, validate(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'superseded']).optional() }), 'query'), admin.contentUpdates);
router.post('/admin/content-updates/:id/review', ...contentAdmins, scopeTo('contentUpdate'), validate(z.object({ decision: z.enum(['approved', 'rejected']) })), admin.reviewContentUpdate);
router.get('/admin/settings/signup', ...superAdmin, admin.signupSettings);
router.put('/admin/settings/signup', ...superAdmin, validate(z.object({ enabled: z.boolean() })), admin.updateSignupSetting);
router.patch('/admin/products/:productId/status', ...superAdmin, validate(z.object({ status: z.enum(['draft', 'published']) })), admin.updateProductStatus);

// Users, teams and companies (G1)
const orgQuery = z.object({ orgId: z.string().uuid().optional() });
const idList = z.array(z.string().uuid()).max(200);
const roleEnum = z.enum([...ALL_ROLES]);
const userCreate = z.object({
  organizationId: z.string().uuid().optional(),
  name: z.string().trim().min(2).max(200),
  email: z.string().trim().email().max(255),
  role: roleEnum,
  password: z.string().min(8, 'Use at least 8 characters').max(200).optional(),
  programIds: idList.optional(),
  productIds: idList.optional(),
  teamIds: idList.optional(),
});
const userUpdate = z
  .object({
    name: z.string().trim().min(2).max(200),
    role: roleEnum,
    status: z.enum(['active', 'disabled']),
    programIds: idList,
    productIds: idList,
    teamIds: idList,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const teamBody = {
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).nullish(),
  managerIds: idList,
  memberIds: idList,
};
router.get('/admin/access-options', ...orgAdmins, validate(orgQuery, 'query'), users.accessOptions);
router.get('/admin/users', ...orgAdmins, validate(orgQuery.extend({
  q: z.string().trim().max(100).optional(),
  role: roleEnum.optional(),
  status: z.enum(['pending', 'active', 'disabled']).optional(),
}), 'query'), users.listUsers);
router.post('/admin/users', ...orgAdmins, validate(userCreate), users.createUser);
router.patch('/admin/users/:userId', ...orgAdmins, validate(userUpdate), users.updateUser);
router.post('/admin/users/:userId/reset-password', ...orgAdmins, users.resetPassword);
router.get('/admin/teams', ...orgAdmins, validate(orgQuery, 'query'), users.listTeams);
router.post('/admin/teams', ...orgAdmins, validate(z.object({
  organizationId: z.string().uuid().optional(),
  ...teamBody,
  managerIds: idList.default([]),
  memberIds: idList.default([]),
})), users.createTeam);
router.patch('/admin/teams/:teamId', ...orgAdmins, validate(z.object(teamBody).partial().refine((v) => Object.keys(v).length > 0, 'Nothing to update')), users.updateTeam);
router.delete('/admin/teams/:teamId', ...orgAdmins, users.deleteTeam);
router.get('/admin/companies', ...superAdmin, users.listCompanies);
router.post('/admin/companies', ...superAdmin, validate(z.object({
  name: z.string().trim().min(2).max(200),
  admin: z.object({
    name: z.string().trim().min(2).max(200),
    email: z.string().trim().email().max(255),
    password: z.string().min(8, 'Use at least 8 characters').max(200).optional(),
  }),
})), users.createCompany);
router.patch('/admin/companies/:orgId', ...superAdmin, validate(z.object({
  name: z.string().trim().min(2).max(200),
  status: z.enum(['active', 'disabled']),
}).partial().refine((v) => Object.keys(v).length > 0, 'Nothing to update')), users.updateCompany);

// Products: setup, onboarding steps and documents (G2)
const webUrl = z.string().trim().max(500).regex(/^https?:\/\/[^\s]+$/i, 'Use a full web address starting with https://');
const sourceRef = z.string().trim().max(500).regex(/^(https?|doc):\/\/[^\s]+$/i, 'Use a web address (https://…) or a document reference (doc://…)');
const shortText = (max) => z.string().trim().max(max);
const pathList = z.array(shortText(200)).max(100);
const productBody = {
  name: z.string().trim().min(2).max(200),
  website_url: webUrl.nullish(),
  sitemap_url: webUrl.nullish(),
  exclude_paths: pathList.optional(),
};
const settingsBody = z.object({
  facts: z.object({
    buyer_summary: shortText(2000).default(''),
    pricing_rule: shortText(3000).default(''),
    top_competitors: z.array(shortText(100).min(1)).max(20).default([]),
  }).nullable(),
  course: z.object({
    target_modules: shortText(20).default('10 to 15'),
    lessons_per_module: shortText(20).default('3 to 5'),
    exclude_paths: pathList.default([]),
    comparison_path: shortText(200).nullish(),
    suggested_outline: z.array(shortText(300).min(1)).max(30).default([]),
  }).nullable(),
  segments: z.array(z.object({
    dimension: z.enum([...SEGMENT_DIMENSIONS]),
    name: shortText(100).min(1),
    url: sourceRef,
  })).max(100)
    .refine((list) => new Set(list.map((s) => `${s.dimension}|${s.name.toLowerCase()}`)).size === list.length, 'Each segment name must be unique within its dimension')
    .nullable(),
  objection_groups: z.object({
    groups: z.array(z.object({
      key: z.string().trim().min(2).max(50).regex(/^[a-z0-9:_-]+$/, 'Use lower-case letters, digits, "-", "_" or ":"'),
      label: shortText(200).min(2),
      focus: shortText(2000).min(5),
      urls: z.array(sourceRef).max(50).default([]),
      url_prefix: sourceRef.nullish(),
      target: shortText(20).default('10 to 14'),
    }).refine((g) => g.urls.length || g.url_prefix, 'Give pages or a URL prefix')).max(30)
      .refine((list) => new Set(list.map((g) => g.key)).size === list.length, 'Group keys must be unique'),
    segment_groups: z.object({ focus: shortText(2000).min(5), target: shortText(20) }).optional(),
  }).nullable(),
  personas: z.array(z.object({
    key: z.string().trim().min(2).max(60).regex(/^[a-z0-9_-]+$/, 'Use lower-case letters, digits, "-" or "_"'),
    label: shortText(200).default(''),
    role: shortText(100).min(1),
    industry: shortText(100).nullish(),
    size: shortText(100).nullish(),
    team: shortText(100).nullish(),
    need: shortText(100).nullish(),
    employees: z.number().int().min(2).max(200000).nullish(),
    is_certification: z.boolean().default(false),
  })).max(30)
    .refine((list) => new Set(list.map((p) => p.key)).size === list.length, 'Preset keys must be unique')
    .nullable(),
  // G2c: how the website is read
  website: z.object({
    fetch_mode: z.enum(['auto', 'http', 'browser']).default('auto'),
    max_pages: z.number().int().min(1).max(2000).default(300),
  }).nullable(),
}).partial().refine((v) => Object.keys(v).length > 0, 'Nothing to save');

router.post('/admin/products', ...orgAdmins, validate(z.object({ organizationId: z.string().uuid().optional(), ...productBody })), products.createProduct);
router.get('/admin/products/:productId/setup', ...inProduct, products.getSetup);
router.patch('/admin/products/:productId', ...inProduct, validate(z.object(productBody).partial().refine((v) => Object.keys(v).length > 0, 'Nothing to update')), products.updateProduct);
router.put('/admin/products/:productId/settings', ...inProduct, validate(settingsBody), products.saveSettings);
router.post('/admin/products/:productId/onboarding/:step', ...inProduct, validate(z.object({ force: z.boolean().optional() }).default({})), products.startStep);
router.get('/admin/products/:productId/documents', ...inProduct, products.listDocuments);
router.post('/admin/products/:productId/documents', ...inProduct, products.receiveFile, products.uploadDocument);
router.delete('/admin/documents/:sourceId', ...contentAdmins, scopeTo('source', 'sourceId'), products.removeDocument);

// Content review: segment profiles and the objection library
router.get('/admin/products', ...contentAdmins, content.listProducts);
router.get('/admin/products/:productId/segments', ...inProduct, content.listSegments);
router.post('/admin/segments/:id/approve', ...contentAdmins, scopeTo('segment'), content.approveSegment);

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
router.get('/admin/products/:productId/objections', ...inProduct, validate(objectionFilter, 'query'), content.listObjections);
router.patch('/admin/objections/:id', ...contentAdmins, scopeTo('objection'), validate(objectionEdit), content.updateObjection);
router.post('/admin/objections/review', ...contentAdmins, validate(objectionReview), scopeObjectionIds, content.reviewObjections);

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

const inProgram = [...contentAdmins, scopeTo('program', 'programId')];
const inModule = [...contentAdmins, scopeTo('module')];
const inLesson = [...contentAdmins, scopeTo('lesson')];
router.get('/admin/products/:productId/course', ...inProduct, course.getCourse);
router.post('/admin/programs/:programId/outline/generate', ...inProgram, course.generateOutline);
router.post('/admin/programs/:programId/outline/approve', ...inProgram, course.approveOutline);
router.get('/admin/programs/:programId/academy', ...inProgram, course.getAcademy);
router.post('/admin/programs/:programId/academy', ...inProgram, course.startAcademy);
router.post('/admin/programs/:programId/academy/stop', ...inProgram, course.stopAcademy);
router.patch('/admin/modules/:id', ...inModule, validate(moduleEdit), course.updateModule);
router.delete('/admin/modules/:id', ...inModule, course.deleteModule);
router.post('/admin/modules/:id/write-lessons', ...inModule, course.writeModuleLessons);
router.post('/admin/modules/:id/publish', ...inModule, course.publishModule);
router.patch('/admin/lessons/:id', ...inLesson, validate(lessonEdit), course.updateLesson);
router.post('/admin/lessons/:id/regenerate', ...inLesson, validate(regenerateBody), course.regenerateLesson);
router.post('/admin/lessons/:id/approve', ...inLesson, course.approveLesson);
router.get('/admin/jobs/:jobId', ...contentAdmins, course.getJob);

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
const inRevision = [...contentAdmins, scopeTo('revision')];
router.post('/admin/lessons/:id/revisions', ...inLesson, validate(revisionStart), course.startRevision);
router.post('/admin/lessons/:id/questions/recheck', ...inLesson, course.recheckLessonQuestions);
router.patch('/admin/lesson-revisions/:id', ...inRevision, validate(revisionEdit), course.editRevision);
router.post('/admin/lesson-revisions/:id/approve', ...inRevision, course.approveRevision);
router.post('/admin/lesson-revisions/:id/reject', ...inRevision, course.rejectRevision);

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
const inQuestion = [...contentAdmins, scopeTo('question')];
router.get('/admin/modules/:id/questions', ...inModule, validate(questionStatusFilter, 'query'), course.listQuestions);
router.post('/admin/modules/:id/questions/build', ...inModule, course.buildQuestions);
router.post('/admin/modules/:id/questions/approve', ...inModule, course.approveQuestions);
router.patch('/admin/questions/:id', ...inQuestion, validate(questionEdit), course.updateQuestion);
router.post('/admin/questions/:id/status', ...inQuestion, validate(z.object({ status: z.enum(['verified', 'retired']) })), course.setQuestionStatus);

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
const inPersona = [...contentAdmins, scopeTo('persona')];
router.get('/admin/products/:productId/personas', ...inProduct, personas.listPersonas);
router.post('/admin/products/:productId/personas', ...inProduct, validate(personaBuild), personas.buildPersonaNow);
router.patch('/admin/products/:productId/roleplay-settings', ...inProduct, validate(roleplaySettings), personas.updateRoleplaySettings);
router.get('/admin/products/:productId/roleplay-sessions', ...inProduct, personas.listSessions);
router.patch('/admin/personas/:id', ...inPersona, validate(personaEdit), personas.updatePersona);
router.post('/admin/personas/:id/status', ...inPersona, validate(z.object({ status: z.enum(['approved', 'retired']) })), personas.setPersonaStatus);

// Certificates (doc 09 step 6.3): list and revoke
router.get('/admin/products/:productId/certificates', ...inProduct, scoring.listCertificates);
router.post('/admin/certificates/:certificateId/revoke', ...contentAdmins, scopeTo('certificate', 'certificateId'), scoring.revokeCertificate);

// ── Manager view (doc 09 step 6.4; G1 scope: teams for sales managers, products for product managers) ──
const reviewers = [...signedIn, requireRole(...REVIEW_ROLES)];
router.get('/manager/programs', ...reviewers, scoring.programs);
router.get('/manager/teams', ...reviewers, users.myTeams);
router.get('/manager/programs/:programId/team', ...reviewers, validate(z.object({ teamId: z.string().uuid().optional() }), 'query'), scoring.team);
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
