## Lab installs wait for the tool cache; Python sets retry when the mirror did not answer (D-276, 2026-12-14)

- `seo-agent/app/lab_runner.py`: `wait_for_cache` polls the cache's `/healthz` every second within the install time
  before any install or the command; logs `lab_install_wait` lines and a `lab.tool_cache_wait` step; a cache that never
  answers fails the run in plain English.
- `seo-agent/app/lab_packages.py`: Python sets retry (`LAB_INSTALL_ATTEMPTS`, `LAB_INSTALL_WAIT_SECONDS`) when pip's
  output means the mirror did not answer (`mirror_unreachable`).
- Tests: `seo-agent/tests/test_lab_cache_wait.py`; `tests/conftest.py` makes the cache answer at once for other tests.
