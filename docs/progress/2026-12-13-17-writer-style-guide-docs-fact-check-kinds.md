## Writer gets the style guide and official docs; fact-check flags by kind (D-203, KAN-48, 2026-12-13)

- **What changed.** draft_topic_flow passes the calendar brief's style guide to the Content Writer (its
  `style_guide` tool returned "" before) and the docs allowlist as `official_docs`; `needs_fact_check` items carry a
  kind (unsupported, not_run, author_confirm, editor_note) and each kind its own reason; the review page shows the
  claim whole (300 characters, cut at a word) instead of cutting it at 160 mid-word. Writer prompt `agents-v5`.
- **Files.** `seo-agent/app/agents/schemas.py` (FactCheckItem, WriterInput.official_docs), `seo-agent/app/agents/catalogue.py`
  (writer instructions), `seo-agent/app/agents/runner.py` (no style guide in the input block when the tool serves it),
  `seo-agent/app/flows/draft_topic.py`, `seo-agent/app/state.py`, `src/lib/seo-agent/callbacks.ts`; tests in
  `seo-agent/tests/test_research_drafting.py` and `tests/editorial-research.test.ts`.
- **Checks run.** seo-agent: ruff, mypy, full pytest with Postgres (1219 passed; the 7 LightGBM tests fail locally for
  want of libomp, as on master). Web: tsc, eslint, vitest editorial-research, seo-v4-agent, editorial-research-drafting.
- **Open.** KAN-53 gap research pass; KAN-54 the owner sets the research source minimum; KAN-55 re-run the Terraform
  article after release.
