## Lab: wake time-outs named in flags, cold starts counted, writer told about Python sets and the pool (D-248, 2026-12-14)

- `seo-agent/app/execution/lab.py`: `wake_errors` for a tool cache that did not wake; pool Deployments that did not wake
  go into `emulator_errors`; wake metric outcome `warm` / `ready` (cold) / `timeout`.
- `seo-agent/app/flows/lab_verify.py`: `lab_packages()`, `_packages_note()`, `_pool_note()` in `lab_tag_note()`; the
  missing-tool flag names a wake time-out.
- `seo-agent/Dockerfile`: copies `lab/python-sets.toml` and `lab/npm/npm-tools.toml` into the agent image.
- Tests: `test_lab_scale_to_zero.py` (wake errors, pool emulator errors, warm vs cold counts), `test_lab_flags.py`
  (writer note lists sets, npm tools and pool emulators only when they are on).
