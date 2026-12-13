## Lab: package mirrors in the tool cache (D-235, KAN-94, 2026-12-14)

- `seo-agent/app/tool_mirrors.py` (cache: PyPI, npm, Terraform/OpenTofu providers, Homebrew bottles; `LAB_TOOL_CACHE_MIRRORS`).
- `seo-agent/app/lab_packages.py`, `seo-agent/app/lab_runner.py` (Python sets, providers, mirror env in a lab run).
- `seo-agent/lab/python-sets.toml`, `seo-agent/lab/sets/` (six hash-locked sets, `compile.sh`); `seo-agent/Dockerfile.lab`.
- `scripts/changed-images.mjs`. Tests: `seo-agent/tests/test_lab_mirrors.py`.
