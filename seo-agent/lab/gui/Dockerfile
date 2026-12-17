# syntax=docker/dockerfile:1
# The Lab's GUI image (KAN-194, D-407): browser and GUI recipes run in Kubernetes Jobs from this image on the dedicated
# linux-lab worker (moks.io/gui=true, D-405). One-shot: a Job runs the recipe runner (or the probes) and exits; nothing
# here listens, polls or stays running. The owner's GNOME session, home and browser profiles are outside Kubernetes.
#
# Every dependency is pinned (KAN-194 "pinned deps", checked by tests/test_lab_recipes.py):
#   - the base: Microsoft's Playwright image by digest, the same release as the browser pool (lab/browser) and the
#     clients; it carries Chromium, Firefox, Xvfb, Node and Python 3.12 for exactly that release;
#   - Playwright: package-lock.json here; npm refuses a tarball whose sha512 is not the lock's; no install scripts;
#   - Claude Code: the native binary from app/data/lab_tools.toml, refused unless its sha256 matches (the same pin as
#     the CLI Lab image, Dockerfile.lab);
#   - FFmpeg: Ubuntu noble's own package at an exact version (FFMPEG_VERSION), for the optional clips and GIFs that
#     lab_media.render makes from a captured recording (KAN-215, D-420), bounded in time, frame rate, width and size.
# Build from seo-agent/:  docker build -f lab/gui/Dockerfile -t moks-cms-lab-gui:ci .
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

ARG TARGETARCH
ENV NODE_ENV=production PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# FFmpeg for the bounded offline renders (KAN-215): the noble release pocket keeps this exact version.
ARG FFMPEG_VERSION=7:6.1.1-3ubuntu5
RUN set -eu; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "ffmpeg=${FFMPEG_VERSION}"; \
    rm -rf /var/lib/apt/lists/*; \
    ffmpeg -hide_banner -version | head -n 1

WORKDIR /opt/lab-gui
COPY lab/gui/package.json lab/gui/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund && npm cache clean --force
COPY lab/gui/browser-steps.mjs ./

# Claude Code, sha256-checked against the Lab's tool list (no npm install script, no auto-update).
COPY app/data/lab_tools.toml /srv/app/data/lab_tools.toml
COPY app/execution/lab_tools.py /srv/app/execution/lab_tools.py
RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    python3 -c "import sys; from pathlib import Path; sys.path.insert(0, '/srv/app/execution'); import lab_tools as t; c = t.load(Path('/srv/app/data/lab_tools.toml')); print(t.install_tool(c.tool('claude'), sys.argv[1], Path('/usr/local/bin')))" "$arch"; \
    claude --version

# The versions the probes expect (lab_probes.gui_pins): what the lock and the tool list say, not what a tool reports.
RUN node -e "const l=require('/opt/lab-gui/package-lock.json').packages; const fs=require('fs'); \
      const claude=(fs.readFileSync('/srv/app/data/lab_tools.toml','utf8').match(/\[tools\.claude\]\s*\nversion = \"([^\"]+)\"/)||[])[1]; \
      if(!claude) throw new Error('claude version not found'); \
      fs.writeFileSync('/opt/lab-gui/pins.json', JSON.stringify({playwright: l['node_modules/playwright'].version, claude}) + '\n');" \
    && cat /opt/lab-gui/pins.json

# The recipe runner, its probes, the approved recipes and the media manifest/render helper (standard library only).
WORKDIR /srv
COPY app/execution/lab_probes.py app/execution/lab_recipes.py app/execution/lab_recipe_runner.py app/execution/lab_media.py app/execution/lab_brand_motion.py /srv/app/execution/
COPY app/data/lab_recipes/ /srv/app/data/lab_recipes/
RUN touch /srv/app/__init__.py /srv/app/execution/__init__.py \
    && test "$(id -u pwuser):$(id -g pwuser)" = "1001:1001"

ARG GIT_SHA=dev
ENV GIT_SHA=${GIT_SHA} HOME=/tmp XDG_CACHE_HOME=/tmp XDG_CONFIG_HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/srv \
    LAB_GUI_HELPER=/opt/lab-gui/browser-steps.mjs LAB_GUI_NODE_PATH=/opt/lab-gui/node_modules LAB_GUI_PINS=/opt/lab-gui/pins.json \
    LAB_FFMPEG=/usr/bin/ffmpeg
USER 1001:1001
# A Job overrides this with `python3 -m app.execution.lab_recipe_runner --recipe <id> --inputs <json>`.
CMD ["python3", "-m", "app.execution.lab_probes", "--set", "gui", "--set", "claude"]
