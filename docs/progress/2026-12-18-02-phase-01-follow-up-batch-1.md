## Phase 01 follow-up, batch 1 (D-447, 2026-12-18)

### What changed

- `src/lib/tick-claim.ts`: `claimWork` and `releaseClaim`, a per-item claim on the existing `claimRound` mechanism.
- `src/lib/editorial/publication.ts`: `publishRequestsTick` claims each publish request, re-reads it, and releases the
  claim; returns `skipped` too (backlog row 7, G-RUN-6).
- `src/lib/seo-intel/calendar.ts`: `createDraftFromItem` reconciles only its own item (row 11, G-PERF-1, part).
- `seo-agent/app/schedules.py`, `seo-agent/app/main.py`: `discovery_precheck` skips the topic finder's pod when
  discovery is off or no source is due (row 13, G-PERF-2, part).
- `seo-agent/app/flows/draft_topic.py`: `draft_requirements` (the CMS limits told to the writer upfront) and
  `linked_sources` (linked research sources count as references) (row 20).
- Docs: D-447; phase-01-reconciliation.md follow-up section.
- No migration, setting, route or dependency.

### Commands and results (local, 2026-12-18)

- seo-agent: `ruff check app tests` passed; `mypy app` no issues (206 files); `pytest -q -rs` 2643 passed, 28 skipped
  (PostgreSQL, reranker model and live-only tests).
- web: `npm run typecheck` passed; `npm run lint` 0 errors (11 existing warnings); vitest: 11 of 12 editorial
  files passed (340 tests, 5 failing in `lab-article-evidence`); that file failed on master a57a17c3 without this change
  too (a plan expiry date, fixed by #778). After rebasing on d4703685, `lab-article-evidence`,
  `editorial-publish-readiness` and `editorial-automation` passed (57 tests).
- The full web suite and the build run in CI on the pull request.

### Open issues

- Rows 6 (reviewed, kept), 12, 14, 25, 27, 31, 32, 33 and 35 are for later batches or are owner decisions.
