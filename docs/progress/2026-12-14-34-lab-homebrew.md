## Lab: real Homebrew in sandbox runs (D-263, 2026-12-14)

- Homebrew 7.0.21 (commit checked) and its portable Ruby in the lab image, read-only at `/opt/linuxbrew`.
- Sandbox pods get an emptyDir at `/home/linuxbrew`; the `brew` wrapper lays out the standard prefix there in links.
- The cache's brew mirror now serves what Homebrew 7 asks for: the signed package list, and bottles and manifests by
  sha256 as a ghcr.io proxy. Runs point brew at it with no fallback to ghcr.io.
- Tried before the PR in a throwaway pod with a proxy to nowhere: `brew install jq` (13 s, with oniguruma),
  `yq k9s` (20 s), `wget` and its dependencies (66 s, cold cache).
- The writer note mentions `brew install`. CI smoke-tests `brew --version` on a read-only root.
