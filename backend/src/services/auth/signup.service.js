/**
 * Public sign-up ("Register & Select Product", doc 09 step 3.3, doc 10 B2):
 *  - only while the SuperAdmin switch `signup_enabled` is on, and only for published products
 *  - the account starts "pending"; AI routes refuse pending users until a SuperAdmin approves
 *  - the email is verified with a 6-digit one-time code (hashed, 15 minutes, 5 attempts)
 *  - responses never reveal whether an email is already registered
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import { ROLES, USER_STATUS } from '../../config/roles.js';
import AppError from '../../utils/AppError.js';
import { sha256 } from '../../utils/hash.js';
import { sendEmail } from '../email/email.service.js';

const RESEND_COOLDOWN_MS = 60_000;
export const GENERIC_REGISTER_MESSAGE = 'If this email can be used, we have sent it a 6-digit code. Enter it to verify your email.';

export async function signupEnabled() {
  const row = await prisma.app_settings.findUnique({ where: { key: 'signup_enabled' } });
  return row ? row.value === true : config.signup.enabledDefault;
}

/** Products a visitor can sign up for: published, with a sales program. */
export async function signupProducts() {
  return prisma.products.findMany({
    where: { status: 'published', programs: { some: { type: 'sales' } } },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
}

const codeHash = (userId, code) => sha256(`${userId}:${code}`);

async function issueCode(user, productName) {
  const last = await prisma.email_verifications.findFirst({ where: { user_id: user.id }, orderBy: { created_at: 'desc' } });
  if (last && Date.now() - last.created_at.getTime() < RESEND_COOLDOWN_MS) return; // resend cool-down
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await prisma.$transaction([
    prisma.email_verifications.updateMany({ where: { user_id: user.id, used_at: null }, data: { used_at: new Date() } }),
    prisma.email_verifications.create({
      data: {
        user_id: user.id,
        code_hash: codeHash(user.id, code),
        expires_at: new Date(Date.now() + config.signup.otpTtlMinutes * 60_000),
      },
    }),
  ]);
  await sendEmail({
    to: user.email,
    subject: `Your ${productName || 'Sales Coach'} verification code: ${code}`,
    text:
      `Hello ${user.name},\n\nYour verification code is ${code}. It expires in ${config.signup.otpTtlMinutes} minutes.\n\n` +
      'After you verify your email, an administrator will approve your account before training opens.\n\n' +
      'If you did not sign up, you can ignore this email.',
  });
}

/** Creates (or refreshes an unverified) self sign-up and sends a code. */
export async function register({ name, email, password, productId }) {
  if (!(await signupEnabled())) throw new AppError('Sign-up is closed at the moment.', 403);
  const product = await prisma.products.findFirst({
    where: { id: productId, status: 'published' },
    include: { programs: { where: { type: 'sales' }, take: 1 } },
  });
  if (!product || !product.programs.length) throw new AppError('Please choose a product from the list.', 400);
  const program = product.programs[0];
  const lower = email.toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);

  const existing = await prisma.users.findUnique({ where: { email: lower } });
  if (existing) {
    // An unverified self sign-up can be restarted (nobody has proved they own the address yet).
    // Anything else gets the same response and no email, so registered addresses are not revealed.
    if (existing.source === 'self_signup' && !existing.email_verified_at) {
      const user = await prisma.users.update({ where: { id: existing.id }, data: { name, password_hash: passwordHash } });
      await prisma.enrollments.upsert({
        where: { user_id_program_id: { user_id: user.id, program_id: program.id } },
        create: { user_id: user.id, program_id: program.id },
        update: {},
      });
      await issueCode(user, product.name);
    }
    return { message: GENERIC_REGISTER_MESSAGE };
  }

  const user = await prisma.users.create({
    data: {
      organization_id: product.organization_id,
      email: lower,
      name,
      password_hash: passwordHash,
      role: ROLES.LEARNER,
      status: USER_STATUS.PENDING,
      source: 'self_signup',
      enrollments: { create: { program_id: program.id } },
    },
  });
  await issueCode(user, product.name);
  return { message: GENERIC_REGISTER_MESSAGE };
}

/** Sends a fresh code to an unverified self sign-up (same generic response). */
export async function resendCode({ email }) {
  const user = await prisma.users.findUnique({ where: { email: email.toLowerCase() } });
  if (user && user.source === 'self_signup' && !user.email_verified_at) await issueCode(user, null);
  return { message: GENERIC_REGISTER_MESSAGE };
}

export async function verifyEmail({ email, code }) {
  const fail = () => new AppError('The code is not correct or has expired. Request a new code and try again.', 400);
  const user = await prisma.users.findUnique({ where: { email: email.toLowerCase() } });
  if (!user || user.email_verified_at) throw fail();
  const row = await prisma.email_verifications.findFirst({
    where: { user_id: user.id, used_at: null },
    orderBy: { created_at: 'desc' },
  });
  if (!row || row.expires_at < new Date() || row.attempts >= config.signup.otpMaxAttempts) throw fail();

  const expected = Buffer.from(row.code_hash);
  const given = Buffer.from(codeHash(user.id, String(code).trim()));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    await prisma.email_verifications.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    throw fail();
  }
  await prisma.$transaction([
    prisma.email_verifications.update({ where: { id: row.id }, data: { used_at: new Date() } }),
    prisma.users.update({ where: { id: user.id }, data: { email_verified_at: new Date() } }),
  ]);
  return { message: 'Your email is verified. An administrator will approve your account soon; you can log in meanwhile.' };
}
