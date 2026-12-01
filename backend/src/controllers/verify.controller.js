import prisma from '../config/database.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';

/**
 * Public certificate check behind the QR code. Returns only what a verifier
 * needs: name, program, date, status (doc 04 section 2).
 */
export const verifyCertificate = catchAsync(async (req, res) => {
  const cert = await prisma.certificates.findUnique({
    where: { code: req.params.code },
    include: { user: { select: { name: true } }, program: { select: { name: true } } },
  });
  if (!cert) throw new AppError('No certificate found with this code.', 404);
  res.json({
    success: true,
    certificate: {
      learnerName: cert.user.name,
      title: cert.title,
      program: cert.program.name,
      issuedAt: cert.issued_at,
      status: cert.status,
      pilot: cert.is_pilot,
    },
  });
});
