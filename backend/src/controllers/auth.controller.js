import bcrypt from 'bcryptjs';
import prisma from '../config/database.js';
import { signToken } from '../middleware/auth.js';
import { USER_STATUS } from '../config/roles.js';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, role: u.role, status: u.status };
}

export const login = catchAsync(async (req, res) => {
  const { email, password } = req.body;
  const user = await prisma.users.findUnique({ where: { email: email.toLowerCase() } });
  const ok = user && (await bcrypt.compare(password, user.password_hash));
  if (!ok || user.status === USER_STATUS.DISABLED) throw new AppError('Email or password is not correct.', 401);

  await prisma.users.update({ where: { id: user.id }, data: { last_login_at: new Date() } });
  res.json({ success: true, token: signToken(user), user: publicUser(user) });
});

export const me = catchAsync(async (req, res) => {
  res.json({ success: true, user: publicUser(req.user) });
});

/**
 * Public sign-up ("Register & Select Product"). To build in Sprint 4 (doc 09, step 3.3):
 * check the signup_enabled setting, create the user as pending with source=self_signup,
 * enrol them in the chosen published program, and email a one-time code.
 */
export const register = catchAsync(async () => {
  throw new AppError('Sign-up is not available yet.', 501);
});

/** Verifies the one-time email code (doc 09, step 3.3). To build in Sprint 4. */
export const verifyEmail = catchAsync(async () => {
  throw new AppError('Email verification is not available yet.', 501);
});
