## KAN-169: every discovery candidate gets one decision, and a run that does not add up fails (D-378, 2026-12-16)

Enterprise hardening requirement 03 (Jira KAN-169, epic KAN-158). Migration 0111.

- Flow (`seo-agent/app/flows/find_content_topics.py`): every raw candidate has a key and exactly one decision; the
  flow decides unusable titles, no-demand keywords and duplicates of other candidates, the web app the rest.
  `accounting_of` is signed (the ledger's `unaccounted` was clamped to 0) and fails the run as `accounting_error`;
  `zero_result_of` says per source why a run made nothing. Metrics `seo_discovery_decisions_total{decision}` and
  `seo_discovery_accounting_errors_total`; `app/runs.py` adds `discovery_decisions` for MCP `list_flow_runs` and
  `get_flow_run`.
- Web app: `saveCandidates` runs in one transaction and returns each stored candidate's decision; `/finish` records
  the flow's decisions and fails a run whose recorded decisions do not equal its raw count.
  `seo_discovery_decisions` (migration 0111, idempotent on run and candidate key), read a page at a time by
  `discovery-decisions.ts`; kept 30 days by the daily retention tick.
- Calendar → Discovery → a run's Details: ledger sentence, Why no new topic, Every candidate grouped by decision and
  paged on the server (`ddec`, `dpage`), titles as text. No new page, tab or menu item.
- Alert `SeoDiscoveryAccountingError`; docs `docs/seo/EDITORIAL_AUTOMATION.md`, D-378, user guide.
- Tests: `seo-agent/tests/test_find_content_topics.py` (one decision per raw candidate, a duplicate across two
  sources, a merge into an open topic, a forced mismatch failing as `accounting_error`, a signed check, more than 20
  rejections, a zero-result run with a provider limit mid-run, an older web app, replay keys, MCP view),
  `tests/discovery-decisions.test.ts` (decisions per branch, a replayed callback adds no row, rollback of a failing
  batch, the finish's check, server-side paging), `tests/migration-0111.test.ts`, `tests/editorial-views.test.ts`,
  `tests/job-queue.test.ts`.
- Not done: production verification. The topic finder is paused by the owner; nothing here starts it. Verification
  waits for the owner's next manual run: the run's Details should list every candidate and the counts add up.
- Rollback: revert; `src/db/rollback/0111_discovery_decisions.down.sql` (manual).
