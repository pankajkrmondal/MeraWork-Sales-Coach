import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';

import config from './config/index.js';
import { morganStream } from './config/logger.js';
import errorHandler from './middleware/errorHandler.js';
import { apiLimiter } from './middleware/rateLimits.js';
import AppError from './utils/AppError.js';
import apiRouter from './routes/index.js';

const app = express();

// Behind a reverse proxy, use X-Forwarded-For so rate limits key on real clients
if (config.trustProxy) app.set('trust proxy', 1);

// BigInt (ai_usage_log ids) safe in JSON
app.set('json replacer', (key, value) => (typeof value === 'bigint' ? value.toString() : value));

app.use(helmet());
app.use(
  cors({
    origin: config.cors.frontendUrl,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);
app.use(morgan(':method :url :status :res[content-length] - :response-time ms', { stream: morganStream }));
app.use(express.json({ limit: '2mb' }));
// Streamed answers (server-sent events) must not be buffered by compression
app.use(
  compression({
    filter: (req, res) => !String(res.getHeader('Content-Type') || '').includes('text/event-stream') && compression.filter(req, res),
  }),
);

app.use('/api', apiLimiter, apiRouter);

app.use((req, res, next) => next(new AppError(`Not found: ${req.originalUrl}`, 404)));
app.use(errorHandler);

export default app;
