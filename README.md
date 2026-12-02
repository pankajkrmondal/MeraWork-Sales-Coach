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
└── docs/                  developer notes
```

## First-time setup

1. **Database.** On the shared PostgreSQL server, create `salescoach_dev` (and later `salescoach_staging`, `salescoach_prod`). Do not reuse ATS databases.
2. **Backend env.** Copy `backend/.env.example` to `backend/.env.development` and fill in the values. Sales Coach reads only `SC_*` variables, so the ATS keys can be pasted in now and swapped for IT's dedicated keys later without code changes.
3. **Install and create tables:**
   ```powershell
   cd backend
   npm install
   npm run db:extensions      # CREATE EXTENSION vector (needs a DB user allowed to do this)
   npm run db:push            # create tables from prisma/schema.prisma
   npm run db:seed            # MeraWork product, Sales Coach program, rubric, admin users from SC_SEED_ADMIN_EMAILS
   npm run test:unit
   npm run dev                # API on http://localhost:5100, health at /api/health
   ```
4. **Day-1 checks (Road-Map doc 10, Part C):**
   ```powershell
   npm run check:sitemap      # lists mera.work pages by group, no AI cost
   npm run check:ai           # model IDs exist, one tiny call per tier, 768-dim embedding, costs logged (a few cents)
   ```
5. **Frontend:**
   ```powershell
   cd ..\frontend
   copy .env.example .env.development
   npm install
   npm run dev                # http://localhost:5174, proxies /api to the backend
   ```

Ports 5100 and 5174 are chosen so Sales Coach can run next to the ATS (5000 and 5173) on the same machine.

## Deploy (staging and production)

Same steps as PEA. Each environment runs two PM2 processes, the API (`*-backend`) and the BullMQ worker (`*-worker`); see `backend/ecosystem.config.cjs`. The env files are not in git: put `frontend/.env.<env>` and `backend/.env.<env>` on the server first. Production uses `SC_PORT=5101`, the `salescoach_prod` database and its own JWT secret.

Unlike PEA, Sales Coach owns its database, so `prisma/schema.prisma` is the source of truth: use `db:push`, never `prisma db pull`. If a push would drop data, Prisma stops and asks; review the change, don't add `--accept-data-loss` blindly.

**Staging**

```bash
cd /var/www/html/salescoach-staging-aapnainfotech/frontend
npm ci
npm run build:staging        # → dist/

cd /var/www/html/salescoach-staging-aapnainfotech/backend
npm ci
npm run db:extensions:staging   # first deploy only (needs a DB user allowed to CREATE EXTENSION)
npm run db:push:staging         # sync tables with prisma/schema.prisma
npx prisma generate
npm run db:seed:staging         # first deploy only
pm2 start ecosystem.config.cjs --only "sales-coach-staging-backend,sales-coach-staging-worker"
pm2 save
pm2 logs sales-coach-staging-backend --lines 50
pm2 reload sales-coach-staging-backend sales-coach-staging-worker
```

**Production**

```bash
cd /var/www/html/salescoach-production-aapnainfotech/frontend
npm ci
npm run build:prod           # → dist/

cd /var/www/html/salescoach-production-aapnainfotech/backend
npm ci
npm run db:extensions:prod      # first deploy only
npm run db:push:prod
npx prisma generate
npm run db:seed:prod            # first deploy only
pm2 start ecosystem.config.cjs --only "sales-coach-prod-backend,sales-coach-prod-worker"
pm2 save
pm2 logs sales-coach-prod-backend --lines 50
pm2 reload sales-coach-prod-backend sales-coach-prod-worker
```

`pm2 start` is needed only the first time; on later deploys `pm2 reload` picks up the new code. Use `npm ci` (not `npm ci --omit=dev`) because `prisma` and `cross-env` are dev dependencies.

## Rules that keep cost and quality under control

- **No code outside `backend/src/ai/` calls a model.** Everything goes through `callAI()` in `ai/gateway.js`, which applies caching, budget caps, schema validation, logging and same-tier fallback.
- **Never send `temperature`** to current Claude models; they reject it.
- **Prompts are versioned files** in `ai/prompts/`; every stored AI output records the prompt version and model.
- **Nothing AI-generated reaches learners without SuperAdmin approval**, including daily-sync updates.
- **Every table carries `organization_id`**, and product data carries `product_id`.
