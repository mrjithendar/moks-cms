## D-257 Lab tool fallbacks can rewrite the command (compat = rewrite) (2026-12-14)

- **Why.** D-225 allowed only drop-in fallbacks (terraform → tofu: same command line). A fallback that needs the
  command changed, such as `k3s kubectl` for `kubectl` or `awslocal` for `aws`, could not be listed.
- **Change.** `seo-agent/app/data/lab_tools.toml` accepts `compat = "rewrite"` with optional
  `rewrite_args = { <fallback> = ["arg", …] }`. When the tool cannot be installed, the run's tools folder gets a small
  script under the tool's name that runs the fallback with those fixed arguments in front of the line's own (the
  drop-in case is still a link). The logic is `use_fallback()` in `seo-agent/app/execution/lab_tools.py`; the lab
  runner's `Installer` calls it in one line.
- **Words.** The run report's fallback line reads `aws → awslocal 0.22.2 (ran with awslocal instead of aws)`; the
  draft's existing "Verified with a fallback" warning quotes it, so the writer's fact-check sees the rewrite. Metrics
  still read the fallback's name after the arrow.
- **Checks.** `load()` refuses `compat = rewrite` without fallbacks, `rewrite_args` without `compat = rewrite`, and
  `rewrite_args` naming something that is not one of the tool's fallbacks or not a list of strings.
- **Entries.** None added. A fallback must itself be a tool on the list, with the project's published sha256 for
  both architectures. `aws` is not on the list (AWS CLI v2 publishes PGP signatures, no sha256) and `awslocal` is a
  Python wrapper around it, so `aws` → `awslocal` has nothing to install from; the moto sidecar already sets
  `AWS_ENDPOINT_URL`, so `aws` talks to it unchanged. `kubectl` is built into the image (fallbacks only run for cache
  tools) and `k3s` is not available in the lab, so `kubectl` → `k3s kubectl` is not added either.
- **Tests.** `test_lab_tool_cache.py`: a rewrite fallback runs with its name and fixed arguments (quoted arguments
  kept) and the report says so; a rewrite without arguments swaps only the name; the new load checks.
