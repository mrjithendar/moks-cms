## Lab: split the `cloud` Python set (D-258, KAN-94, 2026-12-14)

- `seo-agent/lab/python-sets.toml`: `cloud` replaced by `boto3`, `gcp`, `azure-sdk`, `cloud-apis`; the `oci` set
  lists the `oci` module.
- `seo-agent/lab/sets/`: new `boto3`, `gcp`, `azure-sdk`, `cloud-apis` `.in`/`.txt`; `cloud.in`/`cloud.txt` removed.
- Tests: `test_lab_mirrors.py`, `test_lab_install_time.py`. `uv run pytest tests/test_lab*.py -q -k "set or package
  or python"` and `ruff check` pass.
- Manual steps: none (the lab image and the seo-agent image carry the new locks on release).
