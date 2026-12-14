# syntax=docker/dockerfile:1
# moks-cms-runner (D-114, docs/seo/EXECUTION.md): the SEO agent without the web app, on Ubuntu LTS. The same image is
#   the execution manager (the agent service)   python -m app.main
#   each flow run's pod                         python -m app.runner      (default)
#   the schedule dispatcher                     python -m app.trigger dispatch
# No web server, no Node. Build context is this folder:  docker build -t moks-cms-runner seo-agent
#
# Pinned by digest for reproducible builds. Updates arrive as pull requests from Dependabot (.github/dependabot.yml,
# docker, /seo-agent): a newer build of the same Ubuntu release changes the digest; a newer LTS (28.04) is a new tag that
# a person moves to after CI's smoke test passes. Python is uv's own build at an exact version (Ubuntu's own Python is
# newer than this service supports: pyproject.toml requires 3.13); bump PYTHON_VERSION by hand.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS base
# libgomp1: OpenMP, which the LightGBM wheel links against. ca-certificates: every HTTPS call.
# The official archive first (archive.ubuntu.com and security.ubuntu.com, for amd64 and arm64 alike since 26.04). When
# `apt-get update` fails in any way, every source moves to the next mirror: Canonical's mirror in Azure (where GitHub's
# hosted runners are), then kernel.org's. On 2026-11-30 both official hosts timed out for hours and every release
# failed here while the mirrors answered. Safe: the index files must be signed with the Ubuntu archive key (Signed-By in
# ubuntu.sources), so a mirror can only serve packages the archive signed.
RUN set -eu; \
    ok=; \
    for mirror in "" http://azure.archive.ubuntu.com/ubuntu/ http://mirrors.edge.kernel.org/ubuntu/; do \
      if [ -n "$mirror" ]; then \
        echo "apt: the Ubuntu archive did not answer; trying $mirror" >&2; \
        rm -rf /var/lib/apt/lists/*; \
        sed -i -E "s#^URIs: .*#URIs: $mirror#" /etc/apt/sources.list.d/ubuntu.sources; \
      fi; \
      if apt-get update -o Acquire::Retries=2 -o Acquire::http::Timeout=20 --error-on=any; then ok=1; break; fi; \
    done; \
    [ -n "$ok" ] || { echo "apt: neither the Ubuntu archive nor a mirror answered" >&2; exit 1; }; \
    apt-get install -y --no-install-recommends -o Acquire::Retries=3 ca-certificates libgomp1; \
    rm -rf /var/lib/apt/lists/*

FROM ghcr.io/astral-sh/uv:0.13.13@sha256:b22461f453ec935bce4a4c3f81f6a0b108868936a28d19ba268187a561bb27af AS uv

# --- Python, the locked dependencies and the models -------------------------------------------------------------------
FROM base AS build
ARG PYTHON_VERSION=3.13.17
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_INSTALL_DIR=/opt/python UV_PYTHON_PREFERENCE=only-managed
RUN uv python install --no-bin "$PYTHON_VERSION"

# Download and verify the ONNX models before copying pyproject.toml/uv.lock so dependency bumps never invalidate
# the ~130 MB model layers (seo-agent/tests/test_reranker.py pins these revisions and checksums).
ARG MODEL_REPO=BAAI/bge-small-en-v1.5
ARG MODEL_REV=5c38ec7c405ec4b44b94cc5a9bb96e735b38267a
ARG MODEL_SHA256=828e1496d7fabb79cfa4dcd84fa38625c0d3d21da474a00f08db0f559940cf35
ARG TOKENIZER_SHA256=d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66
RUN mkdir -p /models/bge-small-en-v1.5 \
 && "$(uv python find "$PYTHON_VERSION")" -c "import urllib.request as u; u.urlretrieve('https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REV}/onnx/model.onnx', '/models/bge-small-en-v1.5/model.onnx'); u.urlretrieve('https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REV}/tokenizer.json', '/models/bge-small-en-v1.5/tokenizer.json')" \
 && echo "${MODEL_SHA256}  /models/bge-small-en-v1.5/model.onnx" | sha256sum -c - \
 && echo "${TOKENIZER_SHA256}  /models/bge-small-en-v1.5/tokenizer.json" | sha256sum -c -
ARG RERANKER_REPO=cross-encoder/ms-marco-MiniLM-L6-v2
ARG RERANKER_REV=233902d25c440f23af6f7d6e94d2946bac0bee0a
ARG RERANKER_FILE=onnx/model_qint8_arm64.onnx
ARG RERANKER_SHA256=3573b6b9593cb2f75987a31815d409ca3dd8808629118fd20451bb1a5d90cec7
RUN mkdir -p /models/ms-marco-MiniLM-L6-v2 \
 && "$(uv python find "$PYTHON_VERSION")" -c "import urllib.request as u; u.urlretrieve('https://huggingface.co/${RERANKER_REPO}/resolve/${RERANKER_REV}/${RERANKER_FILE}', '/models/ms-marco-MiniLM-L6-v2/model.onnx'); u.urlretrieve('https://huggingface.co/${RERANKER_REPO}/resolve/${RERANKER_REV}/tokenizer.json', '/models/ms-marco-MiniLM-L6-v2/tokenizer.json')" \
 && echo "${RERANKER_SHA256}  /models/ms-marco-MiniLM-L6-v2/model.onnx" | sha256sum -c - \
 && echo "${TOKENIZER_SHA256}  /models/ms-marco-MiniLM-L6-v2/tokenizer.json" | sha256sum -c -

WORKDIR /srv
COPY pyproject.toml uv.lock ./
# Exactly the locked versions, production dependencies only (uv download cache persists via BuildKit cache mount).
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-install-project --python "$PYTHON_VERSION"
# The Chroma server parts of chromadb, for the advisories in docs/seo/DECISIONS.md D-53. crewai 1.15.44 (#359) no longer
# installs chromadb at all, so this only trims it if a future lock brings it back; either way crewai must import and the
# Chroma server must not.
RUN sp="$(echo /srv/.venv/lib/python3.*/site-packages)" \
 && if [ -d "$sp/chromadb" ]; then \
      rm -rf "$sp/chromadb_rust_bindings" "$sp/chromadb/server" "$sp/chromadb/cli" "$sp/chromadb/app.py" \
             "$sp/chromadb/auth/basic_authn" "$sp/chromadb/auth/simple_rbac_authz" /srv/.venv/bin/chroma \
      && CREWAI_TRACING_ENABLED=false /srv/.venv/bin/python -c "import chromadb.config"; \
    fi \
 && CREWAI_TRACING_ENABLED=false /srv/.venv/bin/python -c "import crewai" \
 && ! /srv/.venv/bin/python -c "import chromadb.server" 2>/dev/null

# --- The image --------------------------------------------------------------------------------------------------------
FROM base AS runtime
RUN groupadd --gid 10001 runner && useradd --uid 10001 --gid runner --no-create-home --home-dir /tmp --shell /usr/sbin/nologin runner
COPY --from=build /opt/python /opt/python
COPY --from=build /srv/.venv /srv/.venv
COPY --from=build /models /models
COPY app /srv/app
# The writer's lab note lists the Python sets and npm tools a run can install (app/flows/lab_verify.py lab_packages);
# Settings → AI & SEO → Lab shows them with each npm tool's version from its package.json (app/lab_settings.py, D-265).
COPY lab/python-sets.toml /srv/lab/python-sets.toml
COPY lab/npm /srv/lab/npm
WORKDIR /srv
# A missing shared library fails the build here, not a run.
RUN /srv/.venv/bin/python -c "import onnxruntime, lightgbm, sklearn, crewai; print('python ok')"
ARG GIT_SHA=dev
# Writable state only under /tmp (an emptyDir in the pod; the root filesystem is read-only). Thread limits: without them
# OpenMP/OpenBLAS and the tokenizers start one thread per core of the node. No CrewAI telemetry. No secrets here.
ENV APP_ENV=production GIT_SHA=$GIT_SHA PATH=/srv/.venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    HOME=/tmp XDG_DATA_HOME=/tmp XDG_CACHE_HOME=/tmp \
    EMBEDDINGS_MODEL_DIR=/models/bge-small-en-v1.5 RAG_RERANKER_DIR=/models/ms-marco-MiniLM-L6-v2 \
    TOKENIZERS_PARALLELISM=false RAYON_NUM_THREADS=1 OMP_NUM_THREADS=2 MALLOC_ARENA_MAX=2 \
    CREWAI_DISABLE_TELEMETRY=true CREWAI_DISABLE_TRACKING=true CREWAI_TRACING_ENABLED=false CREWAI_DISABLE_VERSION_CHECK=true \
    CREWAI_STORAGE_DIR=/tmp/crewai
USER 10001:10001
# 8080 the agent's internal API · 8090 its MCP edge (the service only; a run pod listens on nothing)
EXPOSE 8080 8090
# Python itself is process 1, so SIGTERM from Kubernetes reaches it (app/runner.py records why the run stopped).
CMD ["python", "-m", "app.runner"]
