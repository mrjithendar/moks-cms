## Editorial workflow reliability (D-340, 2026-12-15)

Phase 02: twelve reported workflow faults rechecked against master; those that still existed are fixed with tests.

- `src/lib/editorial/publication.ts`, `lifecycle.ts`, `publication-callbacks.ts`, `src/lib/seo-agent/internal-server.ts`:
  approval and eligibility checked inside the publishing transaction (web and flow), banned approvers no longer count,
  same-run claim replay, run id on publish, after-publish work recorded and reconciled by the sweep.
- `src/lib/editorial/discovery.ts`, `seo-agent/app/flows/find_content_topics.py`: Run now forces every source; the
  news cursor stores when the run read and only moves forward.
- `src/lib/editorial/topic-flows.ts`: back-off for a topic that fails to schedule.
- `src/lib/seo-intel/dataforseo.ts`, `src/lib/editorial/web-research.ts`: shared budget reservations.
- `src/lib/jobs.ts`: a job whose worker dies on every attempt ends failed with the reason.
- `seo-agent/app/runs.py`: guarded run end (`RunStore.finish`), guarded local start.
- `src/lib/editorial/pipeline.ts`, `publishing.ts`, `src/lib/seo-intel/handoff.ts`: `OPEN_STATES` guard on automated moves.
- Migration `0099_workflow_reliability.sql` (additive) with rollback `src/db/rollback/0099_workflow_reliability.down.sql`.
- Docs: `docs/seo/decisions/D-340-editorial-workflow-reliability.md`, `docs/seo/EDITORIAL_AUTOMATION.md`.
- No UI, menu or settings change.
