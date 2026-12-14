#!/bin/sh
# Re-lock every set: run from seo-agent/lab/sets. Universal: every platform's wheels are hashed; the lab picks Linux amd64/arm64.
# A set with torch has a folder with a pyproject.toml instead of a .in file (D-270): it takes torch from the PyTorch CPU
# index and everything else from PyPI.
set -eu
for f in *.in */pyproject.toml; do
  case "$f" in */pyproject.toml) s="${f%/pyproject.toml}" ;; *) s="${f%.in}" ;; esac
  uv pip compile --universal --generate-hashes --only-binary :all: --python-version 3.12 \
    --no-header "$f" -o "$s.txt" &
done
wait
