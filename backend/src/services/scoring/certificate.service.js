/**
 * Readiness and certificates (doc 09 steps 6.1 and 6.3, doc 02 modules 6–7).
 *
 * Readiness on the six dimensions:
 *  - from certification scorecards when the learner has any (the best call per
 *    certification buyer; the best `cert_required_personas` buyers are averaged),
 *    otherwise an estimate from the last 3 practice scorecards
 *  - Product Knowledge blends the roleplay score 50/50 with the learner's quiz
 *    average (best score per module), so it reflects both stages (doc 02 module 6)
 *  - overall = weighted average in code; "ready" at the overall pass mark (80)
 *
 * Certificate: when every module is complete and the learner has passed
 * (blended overall ≥ pass mark) certification calls with `cert_required_personas`
 * different certification buyers. Admin previews never count. Certificates stay
 * "Pilot" until a SuperAdmin records that a sales lead confirmed the scoring
 * (program setting scoring_confirmed, doc 10 B14).
 */
import crypto from 'node:crypto';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { programView } from '../learner/progress.service.js';
import { computeOverall, readinessBand } from './readiness.js';

const PK = 'product_knowledge';
const PRACTICE_ESTIMATE_CALLS = 3;
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U

const round1 = (n) => Math.round(n * 10) / 10;

/** Product Knowledge = average of the roleplay score and the quiz average (when there is one). */
export function blendProductKnowledge(scores, quizAverage) {
  if (quizAverage === null || quizAverage === undefined) return scores.map((s) => ({ ...s }));
  return scores.map((s) => (s.key === PK ? { ...s, roleplay_score: s.score, score: Math.round((Number(s.score) + quizAverage) / 2) } : { ...s }));
}

function averageScores(results, dimensions) {
  return dimensions.map((d) => {
    const vals = results.map((r) => Number(r.dimensions.find((x) => x.key === d.key)?.score ?? 0));
    return { key: d.key, name: d.name, score: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) };
  });
}

/**
 * Pure readiness rules (unit-tested).
 * @param {object} p
 * @param {{key,name,weight}[]} p.dimensions
 * @param {number|null} p.quizAverage
 * @param {{ evaluationId, personaId, personaName, scores: {key,score}[], endedAt }[]} p.certResults  newest first
 * @param {{ evaluationId, scores: {key,score}[] }[]} p.practiceResults  newest first
 */
export function computeReadiness({ dimensions, quizAverage = null, certResults = [], practiceResults = [], required = 1, passMark = 80, courseComplete = false }) {
  const blend = (r) => {
    const dims = blendProductKnowledge(r.scores, quizAverage);
    return { ...r, dimensions: dims, overall: computeOverall(dims, dimensions) };
  };

  // Best certification call per buyer
  const bestByPersona = new Map();
  for (const r of certResults.map(blend)) {
    const prev = bestByPersona.get(r.personaId);
    if (!prev || r.overall > prev.overall) bestByPersona.set(r.personaId, r);
  }
  const perPersona = [...bestByPersona.values()].sort((a, b) => b.overall - a.overall);
  const passing = perPersona.filter((r) => r.overall >= passMark);
  const eligible = courseComplete && passing.length >= required;

  let source = null;
  let used = [];
  if (perPersona.length) {
    source = 'certification';
    used = perPersona.slice(0, required);
  } else if (practiceResults.length) {
    source = 'practice';
    used = practiceResults.slice(0, PRACTICE_ESTIMATE_CALLS).map(blend);
  }

  const dims = used.length ? averageScores(used, dimensions) : null;
  const overall = dims ? computeOverall(dims, dimensions) : null;
  return {
    source,
    overall,
    band: overall === null ? null : readinessBand(overall, passMark),
    dimensions: dims,
    weakDimensions: dims ? dims.filter((d) => d.score < passMark).map((d) => d.key) : [],
    quizAverage: quizAverage === null ? null : round1(quizAverage),
    passMark,
    eligible,
    requirements: { courseComplete, required, passedBuyers: passing.length },
    used: used.map((r) => ({ evaluationId: r.evaluationId, personaName: r.personaName || null, overall: r.overall })),
    certificateBasis: eligible ? passing.slice(0, required) : [],
  };
}

/** Everything needed to compute one learner's readiness. `learner` = { id, role, organization_id }. */
export async function learnerReadiness(learner, programId) {
  const view = await programView(learner, programId);
  const [dimensions, quizBest, evaluations, revoked] = await Promise.all([
    prisma.rubric_dimensions.findMany({ where: { program_id: programId }, orderBy: { sort_order: 'asc' } }),
    prisma.quiz_attempts.groupBy({
      by: ['module_id'],
      where: { user_id: learner.id, submitted_at: { not: null }, module: { program_id: programId } },
      _max: { score: true },
    }),
    prisma.evaluations.findMany({
      where: { status: 'done', session: { user_id: learner.id, is_preview: false, persona: { program_id: programId } } },
      include: {
        session: {
          select: { id: true, mode: true, persona_id: true, ended_at: true, persona: { select: { name: true, is_certification: true } } },
        },
      },
      orderBy: { created_at: 'desc' },
    }),
    // After a revocation only certification calls held later count again
    prisma.certificates.findFirst({
      where: { user_id: learner.id, program_id: programId, status: 'revoked' },
      orderBy: { revoked_at: 'desc' },
      select: { revoked_at: true },
    }),
  ]);
  const certSince = revoked?.revoked_at || null;
  const quizScores = quizBest.map((q) => Number(q._max.score)).filter((n) => Number.isFinite(n));
  const quizAverage = quizScores.length ? quizScores.reduce((a, b) => a + b, 0) / quizScores.length : null;
  const toResult = (e) => ({
    evaluationId: e.id,
    sessionId: e.session.id,
    personaId: e.session.persona_id,
    personaName: e.session.persona.name,
    scores: e.dimension_scores,
    endedAt: e.session.ended_at,
  });
  const settings = view.program.settings || {};
  const readiness = computeReadiness({
    dimensions,
    quizAverage,
    certResults: evaluations
      .filter((e) => e.session.mode === 'certification' && e.session.persona.is_certification)
      .filter((e) => !certSince || (e.session.ended_at && e.session.ended_at > certSince))
      .map(toResult),
    practiceResults: evaluations.filter((e) => e.session.mode === 'practice').map(toResult),
    required: Number(settings.cert_required_personas) || 1,
    passMark: Number(settings.overall_pass_mark) || 80,
    courseComplete: view.totals.modules > 0 && view.totals.modulesComplete === view.totals.modules,
  });
  // Recommended modules from the scorecards behind the readiness, most frequent first
  const usedIds = new Set(readiness.used.map((u) => u.evaluationId));
  const counts = new Map();
  for (const e of evaluations.filter((x) => usedIds.has(x.id))) {
    for (const m of e.feedback?.recommended_modules || []) {
      const c = counts.get(m.id) || { ...m, n: 0 };
      c.n += 1;
      counts.set(m.id, c);
    }
  }
  return {
    view,
    dimensions,
    readiness: {
      ...readiness,
      recommendedModules: [...counts.values()].sort((a, b) => b.n - a.n || a.sort_order - b.sort_order).slice(0, 3),
      scorecards: { certification: evaluations.filter((e) => e.session.mode === 'certification').length, practice: evaluations.filter((e) => e.session.mode === 'practice').length },
    },
  };
}

export function newCertificateCode() {
  const bytes = crypto.randomBytes(12);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % 32]).join('');
  return `SC-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function verifyUrl(code) {
  return `${config.cors.frontendUrl.replace(/\/+$/, '')}/verify/${encodeURIComponent(code)}`;
}

export async function validCertificate(userId, programId) {
  return prisma.certificates.findFirst({ where: { user_id: userId, program_id: programId, status: 'valid' }, orderBy: { issued_at: 'desc' } });
}

/** Issues the certificate when the learner qualifies. Returns the (new or existing) certificate or null. */
export async function issueCertificateIfEligible(userId, programId) {
  const existing = await validCertificate(userId, programId);
  if (existing) return existing;
  const learner = await prisma.users.findUnique({ where: { id: userId }, select: { id: true, role: true, organization_id: true } });
  if (!learner) return null;
  const { view, dimensions, readiness } = await learnerReadiness(learner, programId);
  if (!readiness.eligible) return null;

  const settings = view.program.settings || {};
  const basis = readiness.certificateBasis;
  const dims = averageScores(basis, dimensions); // rubric order
  const overall = Math.round((basis.reduce((s, r) => s + r.overall, 0) / basis.length) * 10) / 10;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const cert = await prisma.certificates.create({
        data: {
          user_id: userId,
          program_id: programId,
          code: newCertificateCode(),
          title: settings.certificate_title || `Certified ${view.program.product.name} Sales Professional`,
          is_pilot: settings.scoring_confirmed !== true,
          overall,
          details: {
            dimensions: dims,
            quiz_average: readiness.quizAverage,
            evaluation_ids: basis.map((r) => r.evaluationId),
            personas: basis.map((r) => r.personaName),
          },
        },
      });
      logger.info('Certificate issued', { userId, programId, code: cert.code, overall, pilot: cert.is_pilot });
      return cert;
    } catch (err) {
      if (err.code !== 'P2002') throw err; // code collision: try another code
    }
  }
  throw new Error('Could not create a unique certificate code');
}

// ── PDF ────────────────────────────────────────────────────────────────

/**
 * Landscape A4 certificate with the verification code and a QR code to the
 * public verify page (doc 09 step 6.3). Returns a Buffer.
 */
export async function certificatePdf(cert, { learnerName, programName, productName }) {
  const url = verifyUrl(cert.code);
  const qr = await QRCode.toBuffer(url, { margin: 1, width: 300, errorCorrectionLevel: 'M' });
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, info: { Title: cert.title, Author: 'MeraWork Sales Coach' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', resolve));

  const W = doc.page.width;
  const H = doc.page.height;
  const navy = '#1f3a5f';
  const gold = '#b8922e';
  doc.rect(20, 20, W - 40, H - 40).lineWidth(3).stroke(navy);
  doc.rect(30, 30, W - 60, H - 60).lineWidth(1).stroke(gold);

  doc.fillColor(navy).font('Helvetica-Bold').fontSize(14).text('MERAWORK SALES COACH', 0, 70, { align: 'center', characterSpacing: 3 });
  doc.fillColor('#111').font('Helvetica-Bold').fontSize(30).text(cert.title, 60, 110, { align: 'center', width: W - 120 });
  doc.font('Helvetica').fontSize(14).fillColor('#444').text('This certifies that', 0, 175, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(32).fillColor(navy).text(learnerName, 60, 200, { align: 'center', width: W - 120 });
  doc.font('Helvetica').fontSize(13).fillColor('#444').text(
    `has completed every module of the ${programName} program and passed the scored certification roleplay with an AI ${productName} buyer.`,
    120, 250, { align: 'center', width: W - 240 },
  );

  // Scores
  const dims = cert.details?.dimensions || [];
  const top = 310;
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#111').text(`Overall sales readiness: ${Number(cert.overall).toFixed(1)}%`, 0, top, { align: 'center' });
  const colW = 120;
  const startX = (W - colW * Math.max(dims.length, 1)) / 2;
  dims.forEach((d, i) => {
    const x = startX + i * colW;
    doc.font('Helvetica-Bold').fontSize(16).fillColor(navy).text(`${d.score}`, x, top + 28, { width: colW, align: 'center' });
    doc.font('Helvetica').fontSize(9).fillColor('#555').text(d.name, x + 5, top + 50, { width: colW - 10, align: 'center' });
  });

  // Footer: date, code, QR
  const issued = new Date(cert.issued_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  doc.font('Helvetica').fontSize(11).fillColor('#333').text(`Issued ${issued}`, 70, H - 135);
  doc.text(`Certificate ID: ${cert.code}`, 70, H - 117);
  doc.fontSize(9).fillColor('#666').text(`Verify at ${url}`, 70, H - 99, { width: W - 300 });
  if (cert.is_pilot) {
    doc.fontSize(9).fillColor(gold).text('Pilot certificate: issued during the pilot, before the scoring was confirmed by a sales lead.', 70, H - 81, { width: W - 300 });
  }
  doc.image(qr, W - 170, H - 175, { width: 105 });
  doc.fontSize(8).fillColor('#666').text('Scan to verify', W - 170, H - 66, { width: 105, align: 'center' });

  doc.end();
  await done;
  return Buffer.concat(chunks);
}
