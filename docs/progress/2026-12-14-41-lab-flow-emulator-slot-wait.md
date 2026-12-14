## Lab verify: the flow's time limit now includes the emulator-slot wait (D-231, D-260, 2026-12-14)

- A sandbox run with sidecar emulators waits up to one start time (`SEO_LAB_START_TIMEOUT_SECONDS`) for a slot when
  `SEO_LAB_EMULATOR_MAX_RUNS` is set (4 live). The flow's HTTP timeout to the lab did not count that wait, so a queued
  run could outlive the flow's call. `lab_verify._call_lab_manager` now adds one start time when the block gets sidecar
  emulators and the cap is on, as D-268 did for browser slots.
- The tool cache's wake (KAN-105) is not added: the owner keeps the cache always on.
- Tests in `seo-agent/tests/test_lab_pool_wait.py`.
