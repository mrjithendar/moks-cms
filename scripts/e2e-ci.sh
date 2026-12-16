#!/usr/bin/env bash
# Run the browser tests against a throwaway local site (KAN-167): seed a fresh local PGlite database
# (scripts/e2e-seed.ts, invented data), start the fake services (e2e/fake-services.mjs) and the production build
# (`next start`, built beforehand with `npm run build`), run Playwright, then stop both. Nothing here reaches a real
# database, a real model or a real site: DATABASE_URL is refused by the seed and APP_ENV must not be production.
#
#   npm run build && scripts/e2e-ci.sh e2e/calendar-responsive.spec.ts
#
# CI (job `e2e` in .github/workflows/ci-moks-cms.yml) sets E2E_CHANNEL=chromium; on a workstation the installed Chrome
# is used. Logs go to E2E_LOG_DIR (default test-results/e2e-logs).
set -euo pipefail

if [[ -n "${DATABASE_URL:-}" || "${APP_ENV:-}" == "production" ]]; then
  echo "Refusing: the browser tests run against a throwaway local database only." >&2
  exit 1
fi

export PORT="${E2E_PORT:-3100}"
export E2E_BASE_URL="http://localhost:$PORT"
export SITE_URL="$E2E_BASE_URL"
export PGLITE_DIR="${PGLITE_DIR:-$(mktemp -d)/e2e-db}"
export NEXT_TELEMETRY_DISABLED=1
# Throwaway secrets for this run only (never printed).
export E2E_ADMIN_PASSWORD="${E2E_ADMIN_PASSWORD:-e2e-$(openssl rand -hex 12)}"
export SETTINGS_ENCRYPTION_KEY="${SETTINGS_ENCRYPTION_KEY:-$(openssl rand -hex 32)}"
export BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}"
LOG_DIR="${E2E_LOG_DIR:-test-results/e2e-logs}"
mkdir -p "$LOG_DIR"

pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT

echo "Seeding $PGLITE_DIR"
NODE_OPTIONS=--conditions=react-server npx tsx scripts/e2e-seed.ts >"$LOG_DIR/seed.log" 2>&1 || { tail -50 "$LOG_DIR/seed.log"; exit 1; }
tail -3 "$LOG_DIR/seed.log"

node e2e/fake-services.mjs >"$LOG_DIR/fake-services.log" 2>&1 &
pids+=($!)
# The fakes stand in for the model and IndexNow; no local worker (E2E_WORKER unset), so no background job moves the
# seeded items while the tests run.
ANTHROPIC_API_KEY=sk-ant-fake ANTHROPIC_BASE_URL=http://localhost:3199 INDEXNOW_ENDPOINT=http://localhost:3199/indexnow \
  INDEXNOW_KEY=0123456789abcdef0123456789abcdef SEO_VERIFY_FETCH_ORIGIN="$E2E_BASE_URL" \
  npx next start -p "$PORT" >"$LOG_DIR/site.log" 2>&1 &
pids+=($!)

echo "Waiting for $E2E_BASE_URL"
for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null "$E2E_BASE_URL/"; then break; fi
  sleep 2
done
curl -fsS -o /dev/null "$E2E_BASE_URL/" || { echo "The site did not start." >&2; tail -50 "$LOG_DIR/site.log"; exit 1; }

npx playwright test "$@"
