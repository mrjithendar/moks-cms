#!/usr/bin/env bash
# The commit a published image was built from: its GIT_SHA (both Dockerfiles set it from the build argument), read
# without a login from GitHub's container registry. Prints the 40-character commit, or nothing when it cannot be read
# (no such tag, registry unreachable, an image without GIT_SHA): the caller then builds the image.
#
#   scripts/published-sha.sh ghcr.io/mrjithendar/moks-cms-runner [tag, default latest]
#
# ci-moks-cms.yml (job scope, D-117) builds an image when its code changed since the commit its :latest came from, so
# a release that failed or was cancelled is rebuilt by the next merge instead of being skipped for good.
set -uo pipefail

image="${1:?usage: published-sha.sh <ghcr.io/owner/name> [tag]}"
tag="${2:-latest}"
path="${image#ghcr.io/}"
api="https://ghcr.io/v2/$path"
index='application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json'
single='application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'

token="$(curl -fsS --max-time 20 "https://ghcr.io/token?scope=repository:$path:pull" | jq -er .token 2>/dev/null)" || exit 0
get() { curl -fsSL --max-time 30 -H "Authorization: Bearer $token" "$@"; }

top="$(get -H "Accept: $index, $single" "$api/manifests/$tag")" || exit 0
# A multi-architecture tag is an index: every architecture is built from the same commit, so the first one tells.
first="$(jq -r '.manifests[0].digest // empty' <<<"$top" 2>/dev/null)"
if [[ -n "$first" ]]; then
  top="$(get -H "Accept: $single" "$api/manifests/$first")" || exit 0
fi
config="$(jq -r '.config.digest // empty' <<<"$top" 2>/dev/null)"
[[ -n "$config" ]] || exit 0
get "$api/blobs/$config" | jq -r '.config.Env[]? | select(startswith("GIT_SHA=")) | ltrimstr("GIT_SHA=")' 2>/dev/null |
  grep -E '^[0-9a-f]{40}$' | head -n 1
exit 0
