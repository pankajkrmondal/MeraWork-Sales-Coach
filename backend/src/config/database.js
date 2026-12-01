import { PrismaClient } from '@prisma/client';
import config from './index.js';
import logger from './logger.js';

const prisma = new PrismaClient({
  datasources: { db: { url: config.databaseUrl } },
  log: config.isProd ? ['error'] : ['error', 'warn'],
});

export async function connectDatabase() {
  if (!config.databaseUrl) {
    throw new Error(`SC_DATABASE_URL is not set (NODE_ENV=${config.env}). See backend/.env.example.`);
  }
  await prisma.$connect();
  logger.info('✅ Database connected');
}

export async function disconnectDatabase() {
  await prisma.$disconnect();
  logger.info('Database disconnected');
}

export default prisma;
