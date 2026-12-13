#!/usr/bin/env bash
# The lab image's size (KAN-92), for CI: written to the job summary on every build. It fails the build only when the
# owner has set the repository variable LAB_IMAGE_MAX_MB; empty means no limit.
#   seo-agent/scripts/lab-image-size.sh <image ref>
set -euo pipefail
image="${1:?usage: lab-image-size.sh <image ref>}"
bytes=$(docker image inspect --format '{{.Size}}' "$image")
mb=$(( (bytes + 1048575) / 1048576 ))
limit="${LAB_IMAGE_MAX_MB:-}"
line="Lab image $image: ${mb} MB ($([[ -n "$limit" ]] && echo "limit ${limit} MB" || echo "no limit set: repository variable LAB_IMAGE_MAX_MB"))"
echo "$line"
[[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "- $line" >> "$GITHUB_STEP_SUMMARY"
if [[ -n "$limit" ]]; then
  [[ "$limit" =~ ^[0-9]+$ ]] || { echo "::error::LAB_IMAGE_MAX_MB must be a whole number of MB, not '$limit'"; exit 1; }
  if (( mb > limit )); then
    echo "::error::The lab image is ${mb} MB, over the ${limit} MB limit (LAB_IMAGE_MAX_MB). Move a tool to install-on-demand or raise the limit."
    exit 1
  fi
fi
