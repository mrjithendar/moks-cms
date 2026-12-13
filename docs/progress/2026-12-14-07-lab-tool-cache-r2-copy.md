## Lab: tool cache second copy in R2 + manifest in site backups (D-236, KAN-107, 2026-12-14)

- `seo-agent/app/tool_cache_r2.py` (new), `seo-agent/app/tool_cache.py`: volume → R2 → original site; copy once per sha256; manifest.
- `src/lib/backup/format.ts`, `src/lib/backup/create.ts`: `deployment/lab-tool-cache.json` in a backup.
- `seo-agent/Dockerfile.lab`, `scripts/changed-images.mjs`: the new module.
- Tests: `seo-agent/tests/test_lab_tool_cache_r2.py`, `tests/backup-lifecycle.test.ts`.
