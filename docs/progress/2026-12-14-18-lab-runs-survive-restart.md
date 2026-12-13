## Lab: runs across a seo-agent restart (D-247, 2026-12-14)

- `seo-agent/app/lab_runner.py`: a 401/403/404 callback logs `lab_callback_unclaimed` and exits with the run's code;
  5xx and connection errors are retried.
- `seo-agent/app/execution/lab.py`: `LabManager.delete_leftovers()` deletes lab Jobs older than this process.
- `seo-agent/app/main.py`: runs it once at startup.
- Tests: `test_lab_restart.py`.
