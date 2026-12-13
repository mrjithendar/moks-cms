## Gap check before a draft is saved (D-204, KAN-53, 2026-12-13)

- **What changed.** draft_topic_flow gets a `gap_research` step: after the first write, the writer's unsupported claims
  go to the Editorial Researcher, whose sourced facts are added to the brief, stored as a new brief of the item, and
  the writer writes again from it (not counted as a problem retry). Once per run; a failed or empty check lets the
  first draft go on.
- **Files.** `seo-agent/app/flows/gap_research.py` (new), `seo-agent/app/flows/draft_topic.py`, `seo-agent/app/state.py`;
  tests in `seo-agent/tests/test_research_drafting.py` and `tests/editorial-research-drafting.test.ts` (a stored brief
  sent back with gap facts is accepted as the item's new latest brief).
- **Checks run.** seo-agent: ruff, mypy, full pytest with Postgres (1225 passed; the 7 LightGBM tests fail locally for
  want of libomp, as on master). Web: tsc, eslint, vitest editorial-research-drafting.
- **Open.** KAN-54 (owner: research source minimum), KAN-55 (re-run the Terraform article after release).
