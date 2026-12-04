/**
 * Readiness scorecard, certificates and the manager view (doc 09 steps 6.1,
 * 6.3, 6.4; doc 08 section 2: readiness, certificates, manager).
 */
import prisma from '../config/database.js';
import { REVIEW_ROLES } from '../config/roles.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';
import { certificatePdf, issueCertificateIfEligible, learnerReadiness, validCertificate } from '../services/scoring/certificate.service.js';
import { learnerDetail, managerPrograms, teamReadiness } from '../services/scoring/team.service.js';
import { assertCanReviewLearner } from '../services/users/access.service.js';

const certView = (c) => (c ? { id: c.id, code: c.code, title: c.title, issued_at: c.issued_at, is_pilot: c.is_pilot, overall: Number(c.overall), status: c.status } : null);

/** The learner's own readiness, certificate status and recent scorecards. */
export const myReadiness = catchAsync(async (req, res) => {
  const { programId } = req.params;
  const { view, readiness } = await learnerReadiness(req.user, programId);
  // Covers a certificate missed earlier (e.g. the course was completed after the certification call)
  const certificate = readiness.eligible ? await issueCertificateIfEligible(req.user.id, programId) : await validCertificate(req.user.id, programId);
  const recent = await prisma.evaluations.findMany({
    where: { status: 'done', session: { user_id: req.user.id, persona: { program_id: programId } } },
    include: { session: { select: { id: true, mode: true, is_preview: true, ended_at: true, persona: { select: { name: true } } } } },
    orderBy: { created_at: 'desc' },
    take: 10,
  });
  res.json({
    success: true,
    program: { id: view.program.id, name: view.program.name, product: view.program.product },
    totals: view.totals,
    readiness,
    certificate: certView(certificate),
    scorecards: recent.map((e) => ({
      sessionId: e.session.id,
      mode: e.session.mode,
      is_preview: e.session.is_preview,
      persona: e.session.persona.name,
      ended_at: e.session.ended_at,
      overall: e.overall === null ? null : Number(e.overall),
    })),
  });
});

/** Certificate PDF: the owner, or a reviewer who may see this learner (team / product scope, G1). */
export const certificateFile = catchAsync(async (req, res) => {
  const cert = await prisma.certificates.findUnique({
    where: { id: req.params.certificateId },
    include: { user: { select: { name: true, organization_id: true } }, program: { include: { product: true } } },
  });
  if (!cert || cert.user.organization_id !== req.user.organization_id) throw new AppError('Certificate not found.', 404);
  if (cert.user_id !== req.user.id) {
    if (!REVIEW_ROLES.includes(req.user.role)) throw new AppError('Certificate not found.', 404);
    await assertCanReviewLearner(req.user, { learnerId: cert.user_id, learnerOrgId: cert.user.organization_id, productId: cert.program.product_id });
  }
  if (cert.status !== 'valid') throw new AppError('This certificate has been revoked.', 410);
  const pdf = await certificatePdf(cert, { learnerName: cert.user.name, programName: cert.program.name, productName: cert.program.product.name });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="certificate-${cert.code}.pdf"`);
  res.send(pdf);
});

// ── Manager ────────────────────────────────────────────────────────────

export const programs = catchAsync(async (req, res) => {
  res.json({ success: true, programs: await managerPrograms(req.user) });
});

export const team = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await teamReadiness(req.user, req.params.programId, { teamId: req.validated?.teamId })) });
});

export const learner = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await learnerDetail(req.user, req.params.programId, req.params.userId)) });
});

// ── SuperAdmin: certificates ───────────────────────────────────────────

export const listCertificates = catchAsync(async (req, res) => {
  const certs = await prisma.certificates.findMany({
    where: { program: { product_id: req.params.productId, organization_id: req.user.organization_id } },
    include: { user: { select: { name: true, email: true } } },
    orderBy: { issued_at: 'desc' },
    take: 500,
  });
  res.json({
    success: true,
    certificates: certs.map((c) => ({ ...certView(c), user: c.user, revoked_at: c.revoked_at, details: c.details })),
  });
});

export const revokeCertificate = catchAsync(async (req, res) => {
  const cert = await prisma.certificates.findFirst({
    where: { id: req.params.certificateId, program: { organization_id: req.user.organization_id } },
  });
  if (!cert) throw new AppError('Certificate not found.', 404);
  if (cert.status === 'revoked') throw new AppError('This certificate is already revoked.', 409);
  const updated = await prisma.certificates.update({
    where: { id: cert.id },
    data: { status: 'revoked', revoked_by: req.user.id, revoked_at: new Date() },
  });
  res.json({ success: true, certificate: certView(updated) });
});
