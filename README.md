# Sales Coach

AI coaching platform. It learns a product from its website and documents, builds a course with quizzes, lets learners practise selling to AI buyers, scores them on six skills and issues a certificate. **MeraWork** (https://mera.work) is the first product and customer.

The plan lives in `..\Road-Map`. Start with doc 13 (current status, all decisions, next steps), then doc 09 (master plan) and doc 11 (Dec 1 decisions and the website-to-functionality map).

## Stack (same as the ATS)

| Part | Technology |
| :--- | :--- |
| Backend | Node.js 20+, Express 5, Prisma 6, PostgreSQL + pgvector, Redis + BullMQ |
| Frontend | React 18, Vite 5, Ant Design 5, React Router 6, TanStack Query |
| AI | OpenRouter (chat models, 3 cost tiers), Gemini `gemini-embedding-001` at 768 dimensions |

## Folder layout

```
sales-coach/
├── backend/
│   ├── prisma/            schema.prisma, seed.js, sql/ (extensions and raw SQL)
│   ├── scripts/           check-ai.mjs (Day-1 AI checks), list-sitemap.mjs (website dry run)
│   ├── evals/             eval sets and runner (see evals/README.md)
│   └── src/
│       ├── config/        env, logger, database, redis, AI routes and prices
│       ├── ai/            gateway.js (the only place that calls a model), openrouter, embeddings, prompts, schemas
│       ├── controllers/ routes/ middleware/
│       ├── services/      ingestion, scoring, sync …
│       ├── queues/ workers/ jobs/
│       └── tests/unit/
├── frontend/src/          pages/learner, pages/admin, pages/manager, pages/verify …
├── redis/                 Redis 5.0.14 for Windows (local development only)
├── scripts/dev.mjs        `npm run dev`: Redis + API + worker + web in one terminal
└── docs/                  developer notes
```

## What has to run

Sales Coach is four processes. All four must run, locally and on every server:

| Process | What it does | Local (port) | Server |
| :--- | :--- | :--- | :--- |
| **Redis** | Job queues (BullMQ) and cache. Keys start with `SC_REDIS_PREFIX` (`sc`, production `sc-prod`), so one Redis can be shared with the ATS | bundled `redis\redis-server.exe` (6379) | system service `redis-server` |
| **API** | `backend/src/server.js`: every `/api` call, daily sync cron | 5100 | PM2 `sales-coach-<env>-backend` |
| **Worker** | `backend/src/workers/index.js`: course generation, ingestion, website sync | none | PM2 `sales-coach-<env>-worker` |
| **Web** | React app | Vite on 5174 (proxies `/api` to 5100) | `frontend/dist` served by nginx |

Without Redis or the worker, logins and learner pages still work, but the admin "generate" buttons, ingestion and the daily sync do not. `GET /api/health` shows all of it:

```json
{"status":"ok","database":"ok","redis":"ok","workers":1,"env":"development"}
```

`status` is `ok` only when the database, Redis and at least one worker are up; otherwise it is `degraded`. The API and the worker also log `✅ Redis reachable` or `❌ Redis is not reachable` at startup.

Ports 5100 and 5174 are chosen so Sales Coach can run next to the ATS (5000 and 5173) on the same machine.

## Run locally (Windows)

**Every day, one command** in the `sales-coach` folder:

```powershell
cd E:\MeraWork-Sales-Coach\sales-coach
npm run dev
```

`scripts/dev.mjs` starts Redis (unless one is already running on 6379, for example the ATS one, which is then reused), then the API and the worker under nodemon (both restart when code in `backend/src` changes), then Vite. Every line is labelled `[redis]`, `[api]`, `[worker]` or `[web]`. Open http://localhost:5174. **Ctrl+C stops everything it started.** If port 5100 or 5174 is already taken, that part is assumed to be running in another terminal and is skipped.

Redis keeps its data in `redis\dump.rdb` (not in git). BullMQ prints "recommended minimum Redis version 6.2" because the Windows build is 5.0.14: harmless, the ATS runs the same version.

Running the parts separately still works (`backend`: `npm run dev`, `npm run dev:worker`; `frontend`: `npm run dev`), but then start Redis yourself with `redis\redis-server.exe redis\redis.windows.conf`.

**First-time setup**

1. **Database.** Development and staging share `salescoach_staging` on the PostgreSQL server; production gets its own `salescoach_prod`. Do not reuse ATS databases.
2. **Env files.** Copy `backend/.env.example` to `backend/.env.development` and `frontend/.env.example` to `frontend/.env.development`, then fill in the values. Sales Coach reads only `SC_*` variables, so the ATS keys can be pasted in now and swapped for IT's dedicated keys later without code changes.
3. **Install and create tables:**
   ```powershell
   npm run setup              # npm install in backend and frontend
   cd backend
   npm run db:extensions      # CREATE EXTENSION vector (needs a DB user allowed to do this)
   npm run db:push            # create tables from prisma/schema.prisma
   npm run db:seed            # MeraWork product, Sales Coach program, rubric, admin users from SC_SEED_ADMIN_EMAILS
   npm run test:unit
   cd ..
   npm run dev
   ```
4. **Day-1 checks (Road-Map doc 10, Part C)**, in `backend`:
   ```powershell
   npm run check:sitemap      # lists mera.work pages by group, no AI cost
   npm run check:ai           # model IDs exist, one tiny call per tier, 768-dim embedding, costs logged (a few cents)
   ```

## Deploy (staging and production)

| | Staging | Production |
| :--- | :--- | :--- |
| URL | https://salescoachstaging.aapnainfotech.com | not set up yet |
| Folder | `/var/www/html/salescoach-staging-aapnainfotech` | `/var/www/html/salescoach-production-aapnainfotech` |
| API port (`SC_PORT`) | 5100 | 5101 |
| Database | `salescoach_staging` | `salescoach_prod` |
| PM2 apps | `sales-coach-staging-backend`, `sales-coach-staging-worker` | `sales-coach-prod-backend`, `sales-coach-prod-worker` |
| Redis prefix | `sc` | `sc-prod` |

The env files are not in git: put `frontend/.env.<env>` and `backend/.env.<env>` on the server first. Production uses its own JWT secret.

Unlike PEA, Sales Coach owns its database, so `prisma/schema.prisma` is the source of truth: use `db:push`, never `prisma db pull`. If a push would drop data, Prisma stops and asks; review the change, don't add `--accept-data-loss` blindly.

**Once per server** (skip what is already done for the ATS on the same server):

```bash
sudo apt install redis-server
sudo systemctl enable --now redis-server   # starts now and at every boot
redis-cli ping                              # PONG
npm install -g pm2
pm2 startup                                 # prints one sudo command: run it, so PM2 starts at boot
```

**Every deploy**, after the new code is on the server:

```bash
cd /var/www/html/salescoach-staging-aapnainfotech/backend
bash deploy.sh staging            # add --first on the very first deploy
```

`backend/deploy.sh` does, in order, and stops at the first failure:

1. checks that `backend/.env.staging` and `frontend/.env.staging` exist;
2. checks that Redis answers `PING` (stops with the install command if not);
3. builds the frontend (`npm ci`, `npm run build:staging` → `frontend/dist`);
4. `npm ci` in backend, `db:push:staging`, `prisma generate` (with `--first` also `db:extensions:staging` and `db:seed:staging`);
5. starts **both** PM2 apps, API and worker, the first time and reloads them afterwards (each is checked on its own, so a missing worker gets started), then `pm2 save`;
6. calls `/api/health` until it reports `ok` (database, Redis and worker), and exits with an error if it does not.

Production is the same with `bash deploy.sh production` in the production folder.

Because Redis is a system service and PM2 restores the saved API and worker at boot, all of it comes back after a server restart.

Useful commands:

```bash
pm2 list                                            # both apps must be "online"
pm2 logs sales-coach-staging-worker --lines 50
curl -s http://127.0.0.1:5100/api/health            # needs "redis":"ok" and "workers":1
redis-cli --scan --pattern 'sc:*' | head            # Sales Coach keys only
```

`npm ci` (not `npm ci --omit=dev`) is used because `prisma` and `cross-env` are dev dependencies.

## Rules that keep cost and quality under control

- **No code outside `backend/src/ai/` calls a model.** Everything goes through `callAI()` in `ai/gateway.js`, which applies caching, budget caps, schema validation, logging and same-tier fallback.
- **Never send `temperature`** to current Claude models; they reject it.
- **Prompts are versioned files** in `ai/prompts/`; every stored AI output records the prompt version and model.
- **Nothing AI-generated reaches learners without SuperAdmin approval**, including daily-sync updates.
- **Every table carries `organization_id`**, and product data carries `product_id`.
