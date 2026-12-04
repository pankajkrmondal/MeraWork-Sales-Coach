/**
 * Manager view (doc 09 step 6.4, doc 02 module 8): team progress and readiness
 * on the six dimensions, skill gaps, certification status, and a drill-down to
 * each learner's scorecards and transcripts.
 * Scope (G1): sales managers see the members of the teams they manage; product
 * managers the programs of their assigned products; organisation admins everyone.
 * An optional team filter narrows the list to one team.
 */
import prisma from '../../config/database.js';
import { ADMIN_ROLES, ROLES } from '../../config/roles.js';
import AppError from '../../utils/AppError.js';
import { assertCanReviewLearner, teamMemberIds, visibleTeams } from '../users/access.service.js';
import { learnerReadiness, validCertificate } from './certificate.service.js';

export async function managerPrograms(user) {
  return prisma.programs.findMany({
    where: {
      organization_id: user.organization_id,
      ...(user.role === ROLES.PRODUCT_MANAGER ? { product_id: { in: user.productIds || [] } } : {}),
    },
    select: { id: true, name: true, product: { select: { id: true, name: true } } },
    orderBy: { name: 'asc' },
  });
}

async function programInOrg(user, programId) {
  const program = await prisma.programs.findFirst({
    where: { id: programId, organization_id: user.organization_id },
    include: { rubric_dimensions: { orderBy: { sort_order: 'asc' } } },
  });
  if (!program) throw new AppError('Program not found.', 404);
  if (user.role === ROLES.PRODUCT_MANAGER && !(user.productIds || []).includes(program.product_id)) {
    throw new AppError('Program not found.', 404);
  }
  return program;
}

/**
 * Which learners the list may show: null = everyone enrolled (no team limit), or a list
 * of user ids. Sales managers are always limited to their teams; a chosen team must be visible.
 */
async function learnerFilter(user, teamId) {
  const teams = await visibleTeams(user);
  if (teamId) {
    if (!teams.some((t) => t.id === teamId)) throw new AppError('Team not found.', 404);
    return teamMemberIds([teamId]);
  }
  if (user.role === ROLES.SALES_MANAGER) return teamMemberIds(teams.map((t) => t.id));
  return null;
}

function certificateView(c) {
  return c ? { id: c.id, code: c.code, issued_at: c.issued_at, is_pilot: c.is_pilot, overall: Number(c.overall) } : null;
}

/** One row per enrolled learner (admins excluded: their calls are previews). */
export async function teamReadiness(user, programId, { teamId } = {}) {
  const program = await programInOrg(user, programId);
  const onlyIds = await learnerFilter(user, teamId);
  const learners = await prisma.users.findMany({
    where: {
      organization_id: user.organization_id,
      role: { notIn: ADMIN_ROLES },
      enrollments: { some: { program_id: programId } },
      ...(onlyIds ? { id: { in: onlyIds } } : {}),
    },
    select: { id: true, name: true, email: true, role: true, status: true, organization_id: true, last_login_at: true },
    orderBy: { name: 'asc' },
  });

  const rows = [];
  for (const learner of learners) {
    const [{ view, readiness }, cert, calls] = await Promise.all([
      learnerReadiness(learner, programId),
      validCertificate(learner.id, programId),
      prisma.roleplay_sessions.groupBy({
        by: ['mode'],
        where: { user_id: learner.id, is_preview: false, persona: { program_id: programId }, turns: { some: {} } },
        _count: { _all: true },
      }),
    ]);
    const count = (mode) => calls.find((c) => c.mode === mode)?._count._all || 0;
    rows.push({
      user: { id: learner.id, name: learner.name, email: learner.email, role: learner.role, status: learner.status, last_login_at: learner.last_login_at },
      modules: view.totals.modules,
      modulesComplete: view.totals.modulesComplete,
      quizAverage: readiness.quizAverage,
      practiceCalls: count('practice'),
      certificationCalls: count('certification'),
      readiness: { source: readiness.source, overall: readiness.overall, band: readiness.band, dimensions: readiness.dimensions, weak: readiness.weakDimensions },
      certificate: certificateView(cert),
    });
  }

  // Average per dimension over learners who have a readiness score (skill gaps)
  const scored = rows.filter((r) => r.readiness.dimensions);
  const averages = program.rubric_dimensions.map((d) => {
    const vals = scored.map((r) => r.readiness.dimensions.find((x) => x.key === d.key)?.score).filter((v) => v !== undefined);
    return { key: d.key, name: d.name, average: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null, learners: vals.length };
  });

  return {
    program: { id: program.id, name: program.name },
    dimensions: program.rubric_dimensions.map((d) => ({ key: d.key, name: d.name })),
    passMark: Number(program.settings?.overall_pass_mark) || 80,
    summary: {
      learners: rows.length,
      courseComplete: rows.filter((r) => r.modules > 0 && r.modulesComplete === r.modules).length,
      certified: rows.filter((r) => r.certificate).length,
      ready: rows.filter((r) => r.readiness.band === 'ready').length,
    },
    averages,
    rows,
  };
}

/** One learner: readiness, certificate and every call with its score. */
export async function learnerDetail(user, programId, learnerId) {
  const program = await programInOrg(user, programId);
  const learner = await prisma.users.findFirst({
    where: { id: learnerId, organization_id: user.organization_id },
    select: { id: true, name: true, email: true, role: true, organization_id: true },
  });
  if (!learner) throw new AppError('Learner not found.', 404);
  if (user.role === ROLES.SALES_MANAGER && ADMIN_ROLES.includes(learner.role)) throw new AppError('Learner not found.', 404);
  await assertCanReviewLearner(user, { learnerId: learner.id, learnerOrgId: learner.organization_id, productId: program.product_id });
  const [{ readiness }, cert, sessions] = await Promise.all([
    learnerReadiness(learner, programId),
    validCertificate(learner.id, programId),
    prisma.roleplay_sessions.findMany({
      where: { user_id: learner.id, persona: { program_id: programId }, turns: { some: {} } },
      include: { persona: { select: { name: true, role: true } }, evaluation: { select: { status: true, overall: true } }, _count: { select: { turns: true } } },
      orderBy: { started_at: 'desc' },
      take: 50,
    }),
  ]);
  return {
    learner: { id: learner.id, name: learner.name, email: learner.email },
    readiness,
    certificate: certificateView(cert),
    sessions: sessions.map((s) => ({
      id: s.id,
      mode: s.mode,
      status: s.status,
      end_reason: s.end_reason,
      is_preview: s.is_preview,
      started_at: s.started_at,
      persona: s.persona,
      messages: s._count.turns,
      scoring: s.evaluation?.status || null,
      score: s.evaluation?.status === 'done' && s.evaluation.overall !== null ? Number(s.evaluation.overall) : null,
    })),
  };
}
