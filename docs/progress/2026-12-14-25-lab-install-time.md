## Lab: installs get their own time (D-254, KAN-94, 2026-12-14)

- `seo-agent/app/execution/lab_tools.py`: `InstallClock`, `InstallTookTooLong`; `fetch_from_cache(clock=)` stops a
  download when the install time is over.
- `seo-agent/app/lab_runner.py`: `run_sandbox(install_timeout_s=)` with one install clock for both passes; the
  command's time no longer shrinks by install time; slow installs are named in stderr.
- `seo-agent/app/lab_packages.py`: `Packages._run` / `_timeout` cap pip, npm and provider fetches by the install clock.
- `seo-agent/app/execution/lab.py`: `LAB_INSTALL_TIMEOUT_SECONDS`; Job deadline, manager wait and `longest_run_s`
  include the install time.
- `seo-agent/app/flows/lab_verify.py`: HTTP timeout includes the install time.
- Tests: `test_lab_install_time.py`. `uv run pytest tests/test_lab*.py -q`, `ruff check`, `mypy app` pass.
- Manual steps: none.
