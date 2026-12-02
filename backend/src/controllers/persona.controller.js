/**
 * SuperAdmin persona review (doc 09 step 5.1): build buyers from segments,
 * edit, approve or retire them, set roleplay rules, and read learners'
 * roleplay transcripts for the realism review. Nothing reaches learners until
 * approved; the approver is stored.
 */
import prisma from '../config/database.js';
import AppError from '../utils/AppError.js';
import { InvalidOutputError, ProviderError } from '../ai/errors.js';
import catchAsync from '../utils/catchAsync.js';
import { buildPersona, checkPersonaCard, PERSONA_DIMENSIONS, storedCardSchema } from '../services/roleplay/persona.service.js';

async function salesProgram(productId, orgId) {
  const program = await prisma.programs.findFirst({
    where: { product_id: productId, organization_id: orgId, type: 'sales' },
    select: { id: true, name: true, settings: true, counterpart: true, product_id: true },
  });
  if (!program) throw new AppError('This product has no sales program.', 404);
  return program;
}

async function personaInOrg(id, orgId) {
  const persona = await prisma.personas.findFirst({ where: { id, organization_id: orgId } });
  if (!persona) throw new AppError('Persona not found.', 404);
  return persona;
}

export const listPersonas = catchAsync(async (req, res) => {
  const program = await salesProgram(req.params.productId, req.user.organization_id);
  const [personas, segments, sessions] = await Promise.all([
    prisma.personas.findMany({ where: { program_id: program.id }, orderBy: [{ is_certification: 'desc' }, { created_at: 'asc' }] }),
    prisma.product_segments.findMany({
      where: { product_id: program.product_id, status: 'approved', dimension: { in: PERSONA_DIMENSIONS } },
      select: { dimension: true, name: true },
      orderBy: [{ dimension: 'asc' }, { name: 'asc' }],
    }),
    prisma.roleplay_sessions.groupBy({ by: ['persona_id'], where: { persona: { program_id: program.id } }, _count: true }),
  ]);
  const options = {};
  for (const d of PERSONA_DIMENSIONS) options[d] = segments.filter((s) => s.dimension === d).map((s) => s.name);
  const used = new Map(sessions.map((s) => [s.persona_id, s._count]));
  res.json({
    success: true,
    program,
    options,
    personas: personas.map((p) => ({ ...p, sessions: used.get(p.id) || 0 })),
  });
});

export const buildPersonaNow = catchAsync(async (req, res) => {
  const program = await salesProgram(req.params.productId, req.user.organization_id);
  const { is_certification, note, ...spec } = req.body;
  try {
    const { persona, costUsd } = await buildPersona({
      programId: program.id, spec, kind: 'admin', isCertification: !!is_certification, note: note || null, userId: req.user.id,
    });
    res.json({ success: true, persona, costUsd });
  } catch (err) {
    if (err instanceof InvalidOutputError || err instanceof ProviderError) {
      throw new AppError(`The persona could not be written: ${err.message}. Please try again.`, 502);
    }
    throw err;
  }
});

/** Edits the card or the certification flag. Any edit needs a fresh approval. */
export const updatePersona = catchAsync(async (req, res) => {
  const persona = await personaInOrg(req.params.id, req.user.organization_id);
  if (persona.status === 'auto') throw new AppError('Learner practice buyers cannot be edited.', 409);
  const data = {};
  if (req.body.card) {
    const parsed = storedCardSchema.safeParse(req.body.card);
    if (!parsed.success) {
      throw new AppError(`The card is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`, 400);
    }
    const { card, errors } = checkPersonaCard(parsed.data);
    if (errors.length) throw new AppError(`The card is not valid: ${errors.join('; ')}.`, 400);
    data.card = card;
    data.name = card.name.slice(0, 200);
  }
  if (typeof req.body.is_certification === 'boolean') data.is_certification = req.body.is_certification;
  const updated = await prisma.personas.update({
    where: { id: persona.id },
    data: { ...data, status: 'draft', approved_by: null, approved_at: null },
  });
  res.json({ success: true, persona: updated });
});

/** approved | retired. Learner practice buyers ("auto") can be approved to list them for everyone. */
export const setPersonaStatus = catchAsync(async (req, res) => {
  const persona = await personaInOrg(req.params.id, req.user.organization_id);
  const { status } = req.body;
  if (status === 'approved' && (persona.card?.hidden_objections?.length || 0) < 3) {
    throw new AppError('This persona has fewer than 3 hidden objections.', 409);
  }
  const updated = await prisma.personas.update({
    where: { id: persona.id },
    data: { status, approved_by: req.user.id, approved_at: new Date() },
  });
  res.json({ success: true, persona: updated });
});

/** Roleplay rules stored in the program settings: required certification buyers, practice gate. */
export const updateRoleplaySettings = catchAsync(async (req, res) => {
  const program = await salesProgram(req.params.productId, req.user.organization_id);
  const settings = { ...(program.settings || {}), ...req.body };
  const updated = await prisma.programs.update({ where: { id: program.id }, data: { settings }, select: { id: true, settings: true } });
  res.json({ success: true, program: updated });
});

/** Recent roleplays of everyone in the program, for the realism review. */
export const listSessions = catchAsync(async (req, res) => {
  const program = await salesProgram(req.params.productId, req.user.organization_id);
  const sessions = await prisma.roleplay_sessions.findMany({
    where: { persona: { program_id: program.id } },
    include: {
      persona: { select: { id: true, name: true, role: true, is_certification: true } },
      user: { select: { name: true, email: true } },
      _count: { select: { turns: true } },
      evaluation: { select: { status: true, overall: true } },
    },
    orderBy: { started_at: 'desc' },
    take: 100,
  });
  res.json({
    success: true,
    sessions: sessions.map((s) => ({
      id: s.id, mode: s.mode, status: s.status, stage: s.stage, end_reason: s.end_reason, is_preview: s.is_preview,
      started_at: s.started_at, ended_at: s.ended_at, turns: s._count.turns, persona: s.persona, user: s.user,
      scoring: s.evaluation?.status || null,
      score: s.evaluation?.status === 'done' && s.evaluation.overall !== null ? Number(s.evaluation.overall) : null,
    })),
  });
});
