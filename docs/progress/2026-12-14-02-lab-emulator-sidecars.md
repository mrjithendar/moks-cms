## Lab: emulator sidecars per run (D-231, KAN-96, 2026-12-14)

- `seo-agent/app/data/lab_emulators.toml`, `seo-agent/app/execution/lab_emulators.py`: the nine emulators, selection,
  native sidecars, `ci-check`.
- `seo-agent/app/execution/lab.py`: `emulators="…"` fence attribute, sidecars in `build_lab_job`, LabManager switches
  and emulator slots. `seo-agent/app/lab_runner.py`: waits for `LAB_EMULATORS`.
- `seo-agent/app/flows/lab_verify.py`: "Verified on emulator" and "emulator not available" flags, writer note.
- `seo-agent/app/config.py`, `seo-agent/app/main.py`: `SEO_LAB_EMULATORS`, `SEO_LAB_EMULATOR_CPU`,
  `SEO_LAB_EMULATOR_MEMORY`, `SEO_LAB_EMULATOR_MAX_RUNS`.
- `seo-agent/Dockerfile.lab`, `scripts/changed-images.mjs`, `.github/workflows/ci-moks-cms.yml`.
- Tests: `seo-agent/tests/test_lab_emulators.py`, `tests/changed-images.test.ts`.
