## Lab: flow timeout includes the pool wake (D-260, KAN-98, 2026-12-14)

- `seo-agent/app/execution/lab.py`: `pool_wait_s`; `longest_run_s` adds the worst pool wait.
- `seo-agent/app/flows/lab_verify.py`: the `/internal/lab/run` timeout adds the run's own pool wait (twice with a
  fallback).
- Tests: `test_lab_pool_wait.py`. `uv run pytest tests/test_lab*.py -q` and `ruff check` pass.
- Manual steps: none.
