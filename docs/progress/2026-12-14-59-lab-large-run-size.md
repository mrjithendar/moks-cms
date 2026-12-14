## Lab: large run size, 2 CPU / 2 GiB (D-288, KAN-130, 2026-12-14)

- `seo-agent/app/execution/lab.py`: `LabSize`, `run_size` (`size="large"`, `lab:size=large`), `VerifiableBlock.size`,
  `build_lab_job(limits=)`, LabManager `large_cpu` / `large_memory`; a large run takes a run slot
  (`SEO_LAB_EMULATOR_MAX_RUNS`).
- `seo-agent/app/config.py`: `SEO_LAB_LARGE_CPU` / `SEO_LAB_LARGE_MEMORY` (defaults 2 / 2Gi).
- `seo-agent/app/main.py`: `size` on `POST /internal/lab/run`.
- `seo-agent/app/flows/lab_verify.py`: sends the block's size, waits for its slot, writer note.
- `seo-agent/app/lab_settings.py`, `docs/settings/seo-agent.md`: the new settings.
- Tests: `seo-agent/tests/test_lab_large_size.py`; related lab tests pass (uv). Full suites left to CI.
- Manual steps: none; jithendar.com needs no change (the code defaults are the owner's values).
