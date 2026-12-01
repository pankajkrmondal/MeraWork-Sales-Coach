import winston from 'winston';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Read env directly: this module can load before config/index.js
const NODE_ENV = process.env.NODE_ENV || 'development';
const LOG_LEVEL = process.env.LOG_LEVEL || (NODE_ENV === 'production' ? 'info' : 'debug');
const LOG_DIR = process.env.LOG_DIR || path.resolve(__dirname, '../../logs');

if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\+?\d[\d\s-]{8,}\d/g;
/** Masks emails and phone numbers so logs never hold personal data. */
const maskFormat = winston.format((info) => {
  if (typeof info.message === 'string') {
    info.message = info.message.replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]');
  }
  return info;
});

const devFormat = winston.format.combine(
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.colorize(),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    return `${timestamp} ${level}: ${message}${metaStr}`;
  }),
);

const jsonFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.json(),
);

const logger = winston.createLogger({
  level: LOG_LEVEL,
  levels: { error: 0, warn: 1, info: 2, http: 3, debug: 4 },
  format: maskFormat(),
  transports: [
    new winston.transports.Console({ format: NODE_ENV === 'production' ? jsonFormat : devFormat }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'error.log'),
      level: 'error',
      format: jsonFormat,
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'combined.log'),
      format: jsonFormat,
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
  ],
  exitOnError: false,
});

winston.addColors({ error: 'red', warn: 'yellow', info: 'green', http: 'magenta', debug: 'cyan' });

/** Morgan stream adapter: HTTP request lines go to the "http" level. */
export const morganStream = {
  write: (message) => logger.http(message.trim()),
};

export default logger;
