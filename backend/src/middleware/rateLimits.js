import rateLimit from 'express-rate-limit';

const message = (text) => ({ success: false, message: text });

/** General API limit per IP. */
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many requests. Please slow down.'),
});

/** Login attempts per IP. */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many login attempts. Please try again in 15 minutes.'),
});

/** Email-code checks per IP: enough for typos, too few to guess a 6-digit code. */
export const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many attempts. Please try again in 15 minutes.'),
});

/** Public certificate checks per IP (QR page): plenty for people, too few to scan codes. */
export const certificateLookupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many checks. Please try again in 15 minutes.'),
});

/** Learning Assistant bursts per IP (the daily per-learner limit is applied in the service). */
export const assistantLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('You are asking very quickly. Please wait a moment.'),
});

/** Roleplay messages per IP (the turn cap and daily session limits are applied in the service). */
export const roleplayLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('You are sending messages very quickly. Please wait a moment.'),
});

/** Public sign-up per IP (doc 09, step 3.3). */
export const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Too many sign-ups from this network. Please try again later.'),
});
