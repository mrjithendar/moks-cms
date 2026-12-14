## Lab Homebrew: CI test, one bottle with the upstream blocked, then working (KAN-94, 2026-12-14)

- `seo-agent/tests/test_lab_mirrors.py::test_one_bottle_with_upstream_blocked_then_working_then_kept`. With the
  cache's upstream blocked and nothing kept, the package list and the bottle fail cleanly and nothing half-written is
  kept. With the upstream back, both are served. With it blocked again, the list comes from the kept copy (`stale`)
  and the bottle from the cache, with no request to ghcr.io.
- Live: `brew install wget` installs in the runner's install step (D-271), then the command runs: exit 0.
