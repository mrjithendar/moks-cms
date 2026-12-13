## Lab: Linux basics and Python base set in the image (D-224, KAN-92, 2026-12-13)

- `seo-agent/Dockerfile.lab`: more Ubuntu packages; Python base set venv at `/opt/lab-python` from a hashed lock file.
- `seo-agent/lab/python-base.in`, `python-base.txt`: the base set and its lock.
- `seo-agent/app/data/lab_tools.toml`: `base_commands` grown; new `python_modules`.
- `seo-agent/app/execution/lab_tools.py`: `python_modules` loaded, checked (imports in the built image) and described.
- `seo-agent/scripts/lab-image-size.sh` + CI: image size in the job summary; `LAB_IMAGE_MAX_MB` limit when set.
- `scripts/changed-images.mjs`: `seo-agent/lab/` → lab image.
- Tests: `seo-agent/tests/test_lab_tools.py`, `test_drafting_and_lab.py`, `tests/changed-images.test.ts`.
