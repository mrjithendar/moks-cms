## Lab: tool cache and run-time installs (D-225, KAN-93, 2026-12-13)

- `seo-agent/app/tool_cache.py`: the cache service (list = allowlist, sha256 checked, files kept on disk).
- `seo-agent/app/execution/lab_tools.py`: `install`, `fallbacks`, `compat`; `commands_in`, `fetch_from_cache`; image install/check skip cache tools; `describe(cache_on)`.
- `seo-agent/app/lab_runner.py`: `Installer` + `run_sandbox` (install, fallbacks, retry after exit 127); PATH restored in the login shell.
- `seo-agent/app/execution/lab.py`, `config.py`, `main.py`: `SEO_LAB_TOOL_CACHE_URL`, `SEO_LAB_INSTALL_ATTEMPTS`, `SEO_LAB_INSTALL_WAIT_SECONDS` → sandbox Job env.
- `seo-agent/app/flows/lab_verify.py`: fallback warning, install reason, installed tools in the step record.
- `seo-agent/app/data/lab_tools.toml`: kustomize, sops (`install = "cache"`); terraform → tofu fallback.
- `seo-agent/Dockerfile.lab`, `scripts/changed-images.mjs`: tool_cache.py in the lab image.
- Tests: `seo-agent/tests/test_lab_tool_cache.py`, `test_drafting_and_lab.py`, `tests/changed-images.test.ts`.
