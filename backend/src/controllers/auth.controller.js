import bcrypt from 'bcryptjs';
import prisma from '../config/database.js';
import { signToken } from '../middleware/auth.js';
import { normalizeRole, USER_STATUS } from '../config/roles.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';
import * as signup from '../services/auth/signup.service.js';
import { changeOwnPassword } from '../services/users/users.service.js';

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: normalizeRole(u.role),
    status: u.status,
    must_change_password: Boolean(u.must_change_password),
    organization: u.organization ? { id: u.organization_id, name: u.organization.name } : undefined,
  };
}

export const login = catchAsync(async (req, res) => {
  const { email, password } = req.body;
  const user = await prisma.users.findUnique({
    where: { email: email.toLowerCase() },
    include: { organization: { select: { name: true, status: true } } },
  });
  const ok = user && (await bcrypt.compare(password, user.password_hash));
  if (!ok || user.status === USER_STATUS.DISABLED || user.organization?.status === 'disabled') {
    throw new AppError('Email or password is not correct.', 401);
  }
  if (user.source === 'self_signup' && !user.email_verified_at) {
    throw new AppError('Please verify your email first. Use the code we sent you, or request a new one.', 403);
  }

  await prisma.users.update({ where: { id: user.id }, data: { last_login_at: new Date() } });
  res.json({ success: true, token: signToken(user), user: publicUser(user) });
});

export const me = catchAsync(async (req, res) => {
  res.json({ success: true, user: publicUser(req.user) });
});

/** The signed-in user changes their password; required after an admin creates or resets the account. */
export const changePassword = catchAsync(async (req, res) => {
  await changeOwnPassword(req.user, req.body);
  const user = await prisma.users.findUnique({ where: { id: req.user.id }, include: { organization: { select: { name: true } } } });
  res.json({ success: true, user: publicUser(user) });
});

/** Public: whether sign-up is open, and the products a visitor can choose. */
export const signupStatus = catchAsync(async (req, res) => {
  const enabled = await signup.signupEnabled();
  res.json({ success: true, enabled, products: enabled ? await signup.signupProducts() : [] });
});

/** Public sign-up ("Register & Select Product", doc 09 step 3.3). */
export const register = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await signup.register(req.body)) });
});

export const resendCode = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await signup.resendCode(req.body)) });
});

/** Verifies the one-time email code. The account then waits for SuperAdmin approval. */
export const verifyEmail = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await signup.verifyEmail(req.body)) });
});
