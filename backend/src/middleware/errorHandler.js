import config from '../config/index.js';
import logger from '../config/logger.js';

// Express recognises error handlers by their four arguments.
// eslint-disable-next-line no-unused-vars
export default function errorHandler(err, req, res, next) {
  const status = err.statusCode || err.status || 500;
  const operational = err.isOperational || status < 500;

  if (status >= 500) {
    logger.error(err.message, { path: req.originalUrl, stack: err.stack });
  } else {
    logger.warn(err.message, { path: req.originalUrl, status });
  }

  res.status(status).json({
    success: false,
    message: operational ? err.message : 'Something went wrong. Please try again.',
    ...(err.details ? { details: err.details } : {}),
    ...(!config.isProd && !operational ? { debug: err.message } : {}),
  });
}
