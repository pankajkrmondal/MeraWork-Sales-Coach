-- Run once per database before `npm run db:push`:  npm run db:extensions
-- pgvector for embeddings (HNSW indexes need pgvector 0.5.0+; check with
--   SELECT extversion FROM pg_extension WHERE extname = 'vector';)
CREATE EXTENSION IF NOT EXISTS vector;
-- gen_random_uuid() is built in from PostgreSQL 13; pgcrypto covers older servers.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
