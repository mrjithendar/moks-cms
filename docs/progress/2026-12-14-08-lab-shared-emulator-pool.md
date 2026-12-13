## Lab: shared emulator pool (D-238, KAN-98, 2026-12-14)

- `seo-agent/app/execution/lab_pool.py`: the pool, selection from the command, per-run env, setup and cleanup.
- `seo-agent/app/execution/lab.py`: `build_lab_job(extra_env=…)`, `LabManager(pool_emulators=…)`.
- `seo-agent/app/lab_runner.py`: per-run setup and cleanup around a sandbox command; `emulators`, `emulator_errors`.
- `seo-agent/app/config.py`, `seo-agent/app/main.py`: `SEO_LAB_POOL_EMULATORS` (empty = off).
- `seo-agent/Dockerfile.lab`, `scripts/changed-images.mjs`: lab_pool.py in the lab image.
- `seo-agent/app/flows/lab_verify.py`: a cloud call an enabled pool emulator serves is run, not marked "can't verify".
- Tests: `seo-agent/tests/test_lab_pool.py`.
