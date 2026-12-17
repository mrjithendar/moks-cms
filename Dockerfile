# syntax=docker/dockerfile:1
# The website image, ghcr.io/mrjithendar/moks-cms (D-117): the web app only. The crews (the SEO agent, its CrewAI
# flows and their run pods) are the other image, moks-cms-runner, from seo-agent/Dockerfile (D-114). Each is built and
# released only when its own code changed (ci-moks-cms.yml, scripts/changed-images.mjs); after a release, job
# `rollout` sets the workloads in namespace jithendar that run it to the new digest (D-167). Until 2026-12-01 this image also carried a full
# copy of the agent (Python, its dependencies and models, D-105), which no site pod used since D-114: 488 MB
# compressed then.
#
# CI builds it for linux/arm64 and linux/amd64, each natively, and publishes both under one tag; a local build is for
# the machine's own platform. Run from the repository root, after `npm run site -- --copy`. Sites run it as
#   Deployment <site> and <site>-worker   node server.js   the site on port 3000, and its background worker
# Debian (node:26-trixie-slim), not Alpine: sharp's native module needs glibc.

# --- The web app -------------------------------------------------------------------------------------------------------
FROM node:26-trixie-slim AS web-deps
WORKDIR /app
COPY package.json package-lock.json ./
# npm download cache persists between builds on the runner (BuildKit cache mount).
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --prefer-offline

FROM node:26-trixie-slim AS web-build
WORKDIR /app
# APP_ENV is baked into the meta robots tag at build time; production is the only indexable value.
ARG APP_ENV=production
ENV APP_ENV=$APP_ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=web-deps /app/node_modules ./node_modules
COPY . .
# The site comes from the repository's sites/<domain>/, outside this build context: run `npm run site -- --copy`
# (SITE=<domain> for another site) before `docker build`, so site/, content/ and public/images/ are real copies.
RUN test -f site/site.json && test -d content && test ! -L content && test -d public/images && test ! -L public/images \
  || { echo 'Run `npm run site -- --copy` before docker build' >&2; exit 1; }
# Next.js build cache persists between builds (incremental compilation). `next build` itself, not `npm run build`: its
# prebuild script (scripts/use-site.mjs) would choose tests/fixtures/site, which is not in the build context
# (.dockerignore), and fail; the copies checked above are what the build uses.
RUN --mount=type=cache,target=/app/.next/cache ./node_modules/.bin/next build

# --- The image ---------------------------------------------------------------------------------------------------------
FROM node:26-trixie-slim AS runtime
# Node's binary only at run time: npm, npx and corepack are removed (nothing runs them, and every one is code a
# compromised pod could use). User node (1000) is the image's own. Node must start here, not first in a pod.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && node --version
# The site: /app. Standalone output already contains server.js, traced node_modules and content/ (CI builds with the test
# fixture site's, as defaults; a site's Deployment mounts its own site/, content/ and public/images/ over them).
WORKDIR /app
COPY --from=web-build --chown=1000:1000 /app/.next/standalone ./
COPY --from=web-build --chown=1000:1000 /app/.next/static ./.next/static
COPY --from=web-build --chown=1000:1000 /app/public ./public
# Bundled fonts for the MOKS-Labs watermark and rasterised Lab charts and terminal captures (KAN-195, D-430): the image
# has no system fonts, so fontconfig reads only these (FONTCONFIG_FILE below, cache under /tmp).
COPY --from=web-build --chown=1000:1000 /app/src/lib/lab-brand/fonts ./src/lib/lab-brand/fonts
# Settings → System & operations → Agent SLOs reads the committed SLO spec and evaluation thresholds (D-435).
COPY --from=web-build --chown=1000:1000 /app/docs/slo/agent-slos.yml /app/docs/slo/eval-thresholds.json ./docs/slo/
# Reported by /api/health so CI can confirm which build is live; scripts/published-sha.sh reads it from the registry to
# decide whether the next release must rebuild this image.
ARG GIT_SHA=dev
# APP_ENV=production: this is the release image, so the production rules (secure cookies, required secrets) apply even
# if a Deployment's own APP_ENV is ever lost; set it to something else to run a non-production site (the smoke tests do).
# No PORT: Next's standalone server listens on 3000 when PORT is unset. Writable state under /tmp (the pod mounts an
# emptyDir there; root is read-only). MALLOC_ARENA_MAX=2 keeps glibc from giving each thread its own arena (sharp/libvips).
ENV NODE_ENV=production APP_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 GIT_SHA=$GIT_SHA \
    HOME=/tmp XDG_DATA_HOME=/tmp XDG_CACHE_HOME=/tmp MALLOC_ARENA_MAX=2 \
    FONTCONFIG_FILE=/app/src/lib/lab-brand/fonts/fonts.conf
USER 1000:1000
EXPOSE 3000
CMD ["node", "server.js"]
