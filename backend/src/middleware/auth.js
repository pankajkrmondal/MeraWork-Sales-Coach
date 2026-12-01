import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import prisma from '../config/database.js';
import { USER_STATUS } from '../config/roles.js';
import AppError from '../utils/AppError.js';

export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, org: user.organization_id }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
  });
}

/** Requires a valid Bearer token; loads the user so status and role are always current. */
export async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new AppError('Please log in.', 401);

    let payload;
    try {
      payload = jwt.verify(token, config.jwt.secret);
    } catch {
      throw new AppError('Your session has expired. Please log in again.', 401);
    }

    const user = await prisma.users.findUnique({ where: { id: payload.sub } });
    if (!user || user.status === USER_STATUS.DISABLED) throw new AppError('Account not available.', 401);
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

/** Allows only the given roles. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new AppError('You do not have access to this.', 403));
    }
    return next();
  };
}

/**
 * Blocks pending accounts. Put on every route that can call the AI, so
 * self-registered users cannot spend the budget before a SuperAdmin approves them.
 */
export function requireActive(req, res, next) {
  if (req.user?.status !== USER_STATUS.ACTIVE) {
    return next(new AppError('Your account is waiting for approval. You can use this once an admin approves it.', 403));
  }
  return next();
}
