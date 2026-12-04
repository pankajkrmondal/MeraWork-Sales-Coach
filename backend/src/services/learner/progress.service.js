/**
 * Learner progress and module locks (doc 09 step 3.1; doc 10 B10: strict order,
 * all modules mandatory, 80% pass mark).
 *
 * A module is complete when every lesson is read and, once the module has
 * verified quiz questions (Sprint 5), its quiz is passed. With strict order, a
 * module opens only when the one before it is complete. Admins see every
 * published module unlocked, so they can preview the course.
 */
import prisma from '../../config/database.js';
import { ROLES } from '../../config/roles.js';
import AppError from '../../utils/AppError.js';
import { canAccessProduct, isOrgAdmin } from '../users/policy.js';

/**
 * Pure lock and completion rules.
 * @param {{ id: string, lessons: { id: string }[] }[]} modules  published, in order
 * @param {object} s
 * @param {Set<string>} s.completedLessonIds
 * @param {Set<string>} s.quizModuleIds    modules that have a quiz (verified questions)
 * @param {Set<string>} s.passedModuleIds  modules whose quiz the learner passed
 * @param {boolean} s.strictOrder
 * @param {boolean} s.bypassLocks
 */
export function computeModuleStates(modules, { completedLessonIds, quizModuleIds, passedModuleIds, strictOrder = true, bypassLocks = false }) {
  let previousComplete = true;
  return modules.map((m) => {
    const lessonsDone = m.lessons.filter((l) => completedLessonIds.has(l.id)).length;
    const lessonsComplete = m.lessons.length > 0 && lessonsDone === m.lessons.length;
    const hasQuiz = quizModuleIds.has(m.id);
    const quizPassed = passedModuleIds.has(m.id);
    const complete = lessonsComplete && (!hasQuiz || quizPassed);
    const unlocked = bypassLocks || !strictOrder || previousComplete;
    previousComplete = previousComplete && complete;
    return { id: m.id, unlocked, complete, lessonsDone, lessonsTotal: m.lessons.length, hasQuiz, quizPassed };
  });
}

/**
 * Admin of this program's product (G1): organisation admins for every product of their
 * organisation, product managers for their assigned products. Admins preview the course
 * unlocked and without enrolment; their roleplays are previews.
 */
export function isProgramAdmin(user, program) {
  return canAccessProduct(user, { id: program.product_id ?? program.product?.id, organization_id: program.organization_id });
}

/** Programs this user can learn: enrolled ones, plus every program they administer. */
export async function learnerPrograms(user) {
  const enrolled = { enrollments: { some: { user_id: user.id } } };
  let where;
  if (isOrgAdmin(user)) where = { organization_id: user.organization_id };
  else if (user.role === ROLES.PRODUCT_MANAGER) where = { organization_id: user.organization_id, OR: [enrolled, { product_id: { in: user.productIds || [] } }] };
  else where = { organization_id: user.organization_id, ...enrolled };
  return prisma.programs.findMany({
    where,
    select: { id: true, name: true, type: true, settings: true, product: { select: { id: true, name: true } } },
    orderBy: { name: 'asc' },
  });
}

async function assertProgramAccess(user, programId) {
  const program = await prisma.programs.findFirst({
    where: { id: programId, organization_id: user.organization_id },
    include: { product: { select: { id: true, name: true } } },
  });
  if (!program) throw new AppError('Course not found.', 404);
  if (!isProgramAdmin(user, program)) {
    const enrolled = await prisma.enrollments.findUnique({ where: { user_id_program_id: { user_id: user.id, program_id: programId } } });
    if (!enrolled) throw new AppError('You are not enrolled in this course.', 403);
  }
  return program;
}

/** Published modules with lessons, progress and lock state for one learner. */
export async function programView(user, programId) {
  const program = await assertProgramAccess(user, programId);
  const modules = await prisma.modules.findMany({
    where: { program_id: programId, status: 'published' },
    orderBy: { sort_order: 'asc' },
    select: {
      id: true, sort_order: true, title: true, kind: true, outline: true,
      lessons: { orderBy: { sort_order: 'asc' }, select: { id: true, sort_order: true, title: true } },
    },
  });
  const lessonIds = modules.flatMap((m) => m.lessons.map((l) => l.id));
  const moduleIds = modules.map((m) => m.id);
  const [done, quizRows, passedRows] = await Promise.all([
    prisma.lesson_progress.findMany({ where: { user_id: user.id, lesson_id: { in: lessonIds } }, select: { lesson_id: true } }),
    prisma.questions.groupBy({ by: ['module_id'], where: { module_id: { in: moduleIds }, status: 'verified' } }),
    prisma.quiz_attempts.findMany({ where: { user_id: user.id, module_id: { in: moduleIds }, passed: true }, select: { module_id: true }, distinct: ['module_id'] }),
  ]);
  const completedLessonIds = new Set(done.map((d) => d.lesson_id));
  const states = computeModuleStates(modules, {
    completedLessonIds,
    quizModuleIds: new Set(quizRows.map((q) => q.module_id)),
    passedModuleIds: new Set(passedRows.map((p) => p.module_id)),
    strictOrder: program.settings?.strict_order !== false,
    bypassLocks: isProgramAdmin(user, program),
  });

  return {
    program: { id: program.id, name: program.name, product: program.product, settings: program.settings, organization_id: program.organization_id, product_id: program.product_id },
    // Admin of this program's product: locks and approvals do not apply, roleplays are previews
    isAdmin: isProgramAdmin(user, program),
    modules: modules.map((m, i) => ({
      id: m.id,
      sort_order: m.sort_order,
      title: m.title,
      kind: m.kind,
      summary: m.outline?.summary || '',
      objectives: m.outline?.objectives || [],
      ...states[i],
      lessons: m.lessons.map((l) => ({ ...l, completed: completedLessonIds.has(l.id) })),
    })),
    totals: {
      modules: modules.length,
      modulesComplete: states.filter((s) => s.complete).length,
      lessons: lessonIds.length,
      lessonsComplete: completedLessonIds.size,
    },
  };
}

/** A lesson the learner may open: module published and unlocked. Returns lesson, module and view. */
export async function openLesson(user, lessonId) {
  const lesson = await prisma.lessons.findUnique({
    where: { id: lessonId },
    include: { module: { select: { id: true, program_id: true, status: true, title: true, sort_order: true } } },
  });
  if (!lesson || lesson.module.status !== 'published') throw new AppError('Lesson not found.', 404);
  const view = await programView(user, lesson.module.program_id);
  const mod = view.modules.find((m) => m.id === lesson.module.id);
  if (!mod?.unlocked) throw new AppError('Finish the earlier modules first to open this one.', 403);
  return { lesson, module: mod, view };
}

export async function completeLesson(user, lessonId) {
  const { lesson } = await openLesson(user, lessonId);
  await prisma.lesson_progress.upsert({
    where: { user_id_lesson_id: { user_id: user.id, lesson_id: lesson.id } },
    create: { user_id: user.id, lesson_id: lesson.id },
    update: { reviewed_at: new Date() }, // going through it again counts as relearning
  });
  return programView(user, lesson.module.program_id);
}
