## Sources without a publisher; calendar status follows the pipeline state (D-188, 2026-12-13)

- **Why.** Live read-only checks: five drafts in `validation_failed` on `sources.N.publisher: Too small` (a source with
  no publisher, not a fact error), and rows whose `status` contradicted `pipeline_state` (drafting on
  generation_failed / research_failed, in_review on validation_failed).
- **What changed.** `lib/content/schema.ts` (publisher optional, "" read as absent), `db/schema.ts` `Source`,
  `lib/posts.ts`, `lib/pages/article.tsx`, `app/admin/posts/PostEditor.tsx`. New `lib/editorial/calendar-status.ts`
  (`STATUS_RULES`, `syncCalendarStatus`), applied in `pipeline.ts` `moveTo()` and `seo-intel/calendar.ts`
  `reconcileCalendar()`. Migration `0085_calendar_status_sync.sql` + rollback.
- **Tests.** `tests/editorial-status-sync.test.ts` (new: rules, moveTo, reconcile, migration 0085 apply/rollback/apply
  over every state × status), `tests/editorial-research-drafting.test.ts` (empty publishers validate; a fact-check
  error still fails).
- **Manual steps.** None. The items already in `validation_failed` for the publisher are re-checked once their post is
  saved, or a person retries them.
