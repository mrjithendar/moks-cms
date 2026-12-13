## Phase 2 follow-ups: step idempotency, flow lists from SPECS, pause stops writing and images (D-184, 2026-12-06)

- **Why.** The rest of the Phase 1 assessment's Phase 2 list after D-176.
- **What changed.**
  - Migration `0081_callback_idempotency.sql` (+ rollback): `seo_callback_requests`.
  - `lib/seo-agent/idempotency.ts` (new) and `internal-server.ts`: a callback with an Idempotency-Key is done once per
    route and key; `seo-intel/jobs.ts` retention removes old keys.
  - seo-agent `webapp.py` (`IDEMPOTENCY_KEY`), `flows/base.py` (`SeoFlow.once`, `once_key`); report, backup, news and
    publish flows send keys for their notifications and the search-engine submission.
  - seo-agent `flows/__init__.py`: every flow gets its own metric label; `test_console.py` checks the TS flow lists.
  - `lib/backup/catalog.ts`: `seo_callback_requests` excluded from backups.
  - Editorial: `policy.ts` `pauseStopsWork` + `workHalted`; `pipeline.ts` (no automatic draft, no image job while
    halted; held-back items written after Resume); `orchestrate.ts` `draftOrDefer`; news and ideas callbacks use it;
    Settings → Publishing and scheduling checkbox; calendar banner.
  - Docs: `docs/seo/EXECUTION.md` "Step idempotency", `docs/seo/EDITORIAL_AUTOMATION.md` "Emergency pause", D-184.
- **Manual steps.** None. The pause option starts off.
