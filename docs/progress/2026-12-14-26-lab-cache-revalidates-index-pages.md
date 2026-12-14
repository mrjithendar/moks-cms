## Lab tool cache: conditional GETs for index pages, rolled out by releases (D-255, KAN-94, 2026-12-14)

- `seo-agent/app/tool_mirrors.py`: `_fetch` (conditional GET, 304 as an answer); `Mirrors(fetch=...)`;
  `_document` keeps `<page>.upstream` with ETag/Last-Modified and revalidates; stale copy kept as before.
- `seo-agent/app/tool_cache.py`: `tool_cache_mirror` logs `upstream` and `ms`.
- `.github/workflows/ci-moks-cms.yml`: `rollout` pins `moks-cms-lab` too, so `deploy/lab-tool-cache` moves to the
  new digest on every release.
- Tests: `test_lab_mirror_revalidation.py`. `uv run pytest tests/test_lab*.py -q`, `ruff check app tests` and
  `mypy app` pass.
- Manual steps: none.
