#!/usr/bin/env bash
# The moks-cms-runner image (seo-agent/Dockerfile, D-114): the execution manager and the run pods, on Ubuntu LTS.
# Never push one that fails this. ci-moks-cms.yml runs it next to the other smoke tests.
#
#   scripts/smoke-runner-image.sh <image> <database url>
#
# <database url> is as seen from inside the container (CI: the job's PostgreSQL service via host.docker.internal).
set -euo pipefail
IMAGE="${1:?usage: $0 <image> <database url>}"
DATABASE_URL="${2:?usage: $0 <image> <database url>}"
here="$(cd "$(dirname "$0")" && pwd)"
# A run pod's restrictions: its own user, a read-only root, /tmp only, no capabilities.
pod=(--user 10001:10001 --read-only --tmpfs /tmp --workdir /srv --cap-drop ALL --security-opt no-new-privileges --add-host host.docker.internal:host-gateway)

echo "Ubuntu LTS, unprivileged, no web server"
docker run --rm "$IMAGE" sh -c '. /etc/os-release; echo "$PRETTY_NAME"; [ "$ID" = ubuntu ] && [ "$VERSION_ID" = 26.04 ]'
docker run --rm "$IMAGE" sh -c '[ "$(id -u)" = 10001 ] && ! command -v node >/dev/null && [ ! -e /app/server.js ]'

echo "The execution manager: the agent service from this image, on both ports"
"$here/smoke-seo-agent-image.sh" "$IMAGE" "$DATABASE_URL"

echo "A run pod: configuration from the environment, the database address from a Secret file, nothing waiting to run"
secrets="$(mktemp -d)"
trap 'rm -rf "$secrets"' EXIT
printf '%s' "$DATABASE_URL" > "$secrets/DATABASE_URL"
chmod 755 "$secrets" && chmod 644 "$secrets/DATABASE_URL"
docker run --rm "${pod[@]}" -e DATABASE_URL="$DATABASE_URL" "$IMAGE" python -c 'import os, psycopg; psycopg.connect(os.environ["DATABASE_URL"], autocommit=True).execute("create table if not exists seo_flow_runs (run_id uuid primary key, status text)")'
out="$(docker run --rm "${pod[@]}" -e APP_ENV=development -e SEO_AGENT_SECRETS_DIR=/secrets -v "$secrets:/secrets:ro" "$IMAGE" python -m app.runner 00000000-0000-4000-8000-000000000000 2>&1)" || { echo "$out" | tail -30; exit 1; }
echo "$out" | grep -q runner_idle || { echo "$out" | tail -30; echo "the run pod did not report an idle exit"; exit 1; }
# Without a run id it must fail, not idle.
code=0; docker run --rm "${pod[@]}" -e APP_ENV=development "$IMAGE" python -m app.runner >/dev/null 2>&1 || code=$?
[ "$code" = 2 ]
echo "Runner image healthy: $IMAGE"
