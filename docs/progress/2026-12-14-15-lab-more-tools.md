## Lab: more tools through Python sets, npm locks and the cache (D-244, KAN-93, 2026-12-14)

- `seo-agent/app/lab_packages.py`: `load_set_commands`, `load_npm_tools`, `Packages.need_commands`, `npm_bins`.
- `seo-agent/app/lab_runner.py`: commands in a line (and commands bash reports missing) install their set or npm tool.
- `seo-agent/lab/python-sets.toml`, `seo-agent/lab/sets/` (9 new sets, devops + ansible-lint), `seo-agent/lab/npm/`
  (9 npm tools), `seo-agent/Dockerfile.lab` (copies the npm locks).
- `seo-agent/app/data/lab_tools.toml`: k3d, supabase, rpk, pulumi.
- Tests: `seo-agent/tests/test_lab_mirrors.py`.
