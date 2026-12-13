## Research gate before writing, claim tagging, keyword checks, clean slug (2026-12-04, D-152)

- **What changed.**
  - The Editorial crew's research must read enough independent sources before the writer starts (the owner's
    minimums; news always needs at least one). Otherwise nothing is written and the calendar shows Research failed
    with the reason.
  - Claims are tagged confirmed, reported or unconfirmed, and the writer presents them that way.
  - Planned-keyword warnings in the validator.
  - Clean slug at handoff.
  - Settings → Editorial calendar → Research checks.
- **Files.**
  - Web library: `src/lib/editorial/research.ts`, `src/lib/seo-agent/callbacks.ts`, `src/lib/seo-intel/handoff.ts`.
  - Settings UI: `src/app/admin/settings/sections/research-checks.tsx`,
    `src/components/editorial/ResearchChecksCard.tsx`, `src/lib/settings-areas.ts`.
  - API: `src/app/api/admin/editorial/research/route.ts`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - SEO agent: `app/crews/research_gate.py`, `app/crews/editorial.py`, `app/flows/new_article.py`.
  - Tests: `tests/editorial-research.test.ts`; agent `tests/test_research_gate.py`.
- **Commands (local, rebased on 75630a99).**
  - `vitest run`: 2055 passed. 1 failed: `site-files`, known local-only with `SITE_CONFIG_DIR`.
  - `tsc` and `eslint` on the changed files: clean.
  - seo-agent `pytest` with Postgres: 888 passed. 7 failed: the known LightGBM tests.
  - `ruff` and `mypy app`: clean.
- **Manual steps.**
  1. Deploy jithendar.com with restart=crews after the release.
  2. Set source minimums if wanted.
