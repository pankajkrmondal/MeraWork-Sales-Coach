#!/usr/bin/env bash
#
# deploy.sh - build and (re)start Sales Coach on a server: frontend build, database
# sync, and the two PM2 processes (API + BullMQ worker). Redis must be up first.
#
#   cd /var/www/html/salescoach-staging-aapnainfotech/backend
#   ./deploy.sh staging            # later deploys
#   ./deploy.sh staging --first    # first deploy: also db:extensions and db:seed
#
#   ./deploy.sh production [--first]   (from /var/www/html/salescoach-production-aapnainfotech/backend)
#
# Safe to run again: it starts the PM2 apps the first time and reloads them later.
# It never writes secrets: the .env.<env> files must already be on the server.

set -euo pipefail
cd "$(dirname "$0")"

ENV_NAME="${1:-}"
FIRST="${2:-}"
case "$ENV_NAME" in
  staging)    NODE_ENV_NAME=staging;    SUFFIX=staging; PM2_ENV=staging; BUILD=build:staging ;;
  production) NODE_ENV_NAME=production; SUFFIX=prod;    PM2_ENV=prod;    BUILD=build:prod ;;
  *) echo "Usage: ./deploy.sh staging|production [--first]"; exit 1 ;;
esac

BACKEND_DIR="$(pwd)"
FRONTEND_DIR="$(cd .. && pwd)/frontend"
ENV_FILE=".env.${NODE_ENV_NAME}"
BACKEND_APP="sales-coach-${PM2_ENV}-backend"
WORKER_APP="sales-coach-${PM2_ENV}-worker"

# Reads one value from the backend env file (no export of secrets into this shell).
env_value() {
  grep -E "^$1=" "${BACKEND_DIR}/${ENV_FILE}" | tail -n 1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}

echo "==> Deploying Sales Coach as ${ENV_NAME}"

# 1. Env files must exist (they are not in git).
for f in "${BACKEND_DIR}/${ENV_FILE}" "${FRONTEND_DIR}/${ENV_FILE}"; do
  if [ ! -f "$f" ]; then
    echo "ERROR: $f not found. Copy it to the server first (see .env.example)."
    exit 1
  fi
done

# 2. Redis must answer: the worker and every queue need it.
REDIS_HOST="$(env_value SC_REDIS_HOST)"; REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
REDIS_PORT="$(env_value SC_REDIS_PORT)"; REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PASSWORD="$(env_value SC_REDIS_PASSWORD)"
echo "==> Checking Redis at ${REDIS_HOST}:${REDIS_PORT}"
if ! command -v redis-cli >/dev/null 2>&1; then
  echo "ERROR: redis-cli not found. Install Redis once:"
  echo "       sudo apt install redis-server && sudo systemctl enable --now redis-server"
  exit 1
fi
AUTH_ARGS=()
if [ -n "${REDIS_PASSWORD}" ]; then AUTH_ARGS=(-a "${REDIS_PASSWORD}"); fi
PONG="$(redis-cli -h "${REDIS_HOST}" -p "${REDIS_PORT}" "${AUTH_ARGS[@]}" ping 2>/dev/null || true)"
if [ "${PONG}" != "PONG" ]; then
  echo "ERROR: Redis did not answer PING (got: '${PONG}'). Start it and make it start at boot:"
  echo "       sudo systemctl enable --now redis-server"
  exit 1
fi
echo "    Redis OK"

# 3. Frontend build (served by nginx from frontend/dist).
echo "==> Building frontend (${BUILD})"
cd "${FRONTEND_DIR}"
npm ci
npm run "${BUILD}"

# 4. Backend dependencies and database. npm ci keeps dev deps: prisma and cross-env live there.
echo "==> Installing backend dependencies"
cd "${BACKEND_DIR}"
npm ci
if [ "${FIRST}" = "--first" ]; then
  echo "==> First deploy: database extensions"
  npm run "db:extensions:${SUFFIX}"
fi
echo "==> Syncing database tables with prisma/schema.prisma"
npm run "db:push:${SUFFIX}"
npx prisma generate
if [ "${FIRST}" = "--first" ]; then
  echo "==> First deploy: seed data"
  npm run "db:seed:${SUFFIX}"
fi

# 5. Start or reload both PM2 apps. Each is checked on its own, so a missing worker
#    is started even when the API already runs.
mkdir -p logs
echo "==> Starting / reloading PM2 apps"
for APP in "${BACKEND_APP}" "${WORKER_APP}"; do
  if pm2 describe "${APP}" >/dev/null 2>&1; then
    echo "    ${APP}: reload"
    pm2 reload "${APP}" --update-env
  else
    echo "    ${APP}: first start"
    pm2 start ecosystem.config.cjs --only "${APP}"
  fi
done
pm2 save

# 6. Health check: database, Redis and the worker must all be up.
PORT="$(env_value SC_PORT)"; PORT="${PORT:-5100}"
echo "==> Health check on port ${PORT}"
HEALTH=""
for _ in $(seq 1 15); do
  sleep 2
  HEALTH="$(curl -fsS "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
  case "${HEALTH}" in *'"status":"ok"'*) break ;; esac
done
echo "    ${HEALTH:-no answer}"
pm2 list
case "${HEALTH}" in
  *'"status":"ok"'*) echo "==> Done: API, worker and Redis are up." ;;
  *) echo "WARNING: not fully healthy. Check: pm2 logs ${BACKEND_APP} --lines 50 ; pm2 logs ${WORKER_APP} --lines 50"; exit 1 ;;
esac
echo "New server? Run 'pm2 startup' once and follow its instructions, so PM2 starts at boot."
