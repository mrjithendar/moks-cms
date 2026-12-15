## Improve without a draft: fresh research (D-326, KAN-141, 2026-12-15)

- Web `src/lib/seo-agent/orchestrate.ts`: `improveCalendarDraft` sends `notes` (not `feedback`) when the item has no
  written draft; `NO_DRAFT_NOTES`; `startDrafting` takes `notes`.
- seo-agent `app/state.py` (`ContentResearchInput.notes`, `ContentResearchState.notes`), `app/flows/content_research.py`
  (notes lead the brief's notes; log line `research_notes`).
- Tests: `tests/seo-intel-cms.test.ts`, `seo-agent/tests/test_research_drafting.py`.
