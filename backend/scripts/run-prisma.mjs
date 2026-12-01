// Runs the Prisma CLI with the env file for NODE_ENV loaded, so the datasource
// (SC_DATABASE_URL) comes from .env.development / .env.staging / .env.production
// exactly as the app sees it. Usage: node scripts/run-prisma.mjs db push
import { spawnSync } from 'node:child_process';
import config from '../src/config/index.js';

if (!config.databaseUrl) {
  console.error(`SC_DATABASE_URL is not set for NODE_ENV=${config.env}. Fill in backend/.env.${config.env}.`);
  process.exit(1);
}

const args = process.argv.slice(2);
const result = spawnSync('npx', ['prisma', ...args], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, SC_DATABASE_URL: config.databaseUrl },
});
process.exit(result.status ?? 1);
