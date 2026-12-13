## Lab: emulators on, images in GHCR, pool from zero (D-245, KAN-96, KAN-98, 2026-12-14)

- `.github/lab-emulator-images.txt` + workflow `mirror-lab-emulators.yml`: every emulator image copied to
  `ghcr.io/mrjithendar/lab-emulators` (all CPU types, digests unchanged, checked).
- `seo-agent/app/data/lab_emulators.toml`: GHCR images, `source`, per-emulator `cpu` / `memory`.
- `seo-agent/app/execution/lab_emulators.py`: `cpu` / `memory` fields, `SEO_LAB_EMULATORS=all` (`enabled_names`).
- `seo-agent/app/execution/lab.py`: demand per pool Deployment, `SEO_LAB_POOL_WAKE_SECONDS` wait for Ready pool pods.
- Tests: `test_lab_emulators.py`, `test_lab_scale_to_zero.py`.
- jithendar.com: settings on, pool images from GHCR, resources and ScaledObjects.
