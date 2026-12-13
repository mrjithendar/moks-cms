#!/bin/sh
# Re-lock every set: run from seo-agent/lab/sets. Universal: every platform's wheels are hashed; the lab picks Linux amd64/arm64.
set -eu
for f in *.in; do
  s="${f%.in}"
  uv pip compile --universal --generate-hashes --only-binary :all: --python-version 3.12 \
    --no-header "$f" -o "$s.txt" &
done
wait
