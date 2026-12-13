## Research reads the official docs or stops (D-207, KAN-57/58/59, 2026-12-13)

- **What changed.** The docs tool tries a timed-out page once more; a brief whose official docs could not be read at
  all is insufficient, not complete. The writer lists each claim it drops as an unsupported item, so the gap check
  sees it. Fact-check claims reach the review whole (up to 1,000 characters) and are cut there at a word.
- **Files.** `seo-agent/app/tools/__init__.py`, `seo-agent/app/agents/runner.py`, `seo-agent/app/agents/catalogue.py`,
  `seo-agent/app/flows/content_research.py`, `seo-agent/app/flows/draft_topic.py`, `src/lib/seo-agent/callbacks.ts`;
  tests in `seo-agent/tests/test_drafting_and_lab.py`, `seo-agent/tests/test_research_drafting.py`,
  `tests/editorial-research.test.ts`.
- **Checks run.** seo-agent: ruff, mypy, full pytest with Postgres (1227 passed; the 7 LightGBM tests fail locally for
  want of libomp, as on master). Web: tsc, eslint, vitest editorial-research and editorial-research-drafting (25).
- **Open.** KAN-55: regenerate the Terraform draft after release.
