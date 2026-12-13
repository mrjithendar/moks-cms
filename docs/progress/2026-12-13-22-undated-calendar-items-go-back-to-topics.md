## Undated calendar items go back to Topics (D-208, KAN-25, 2026-12-13)

- **What changed.** The editorial tick returns calendar items that have no date and were never started (no post, no
  open draft, not a person's, not added by hand or from Git) to Topics: the item is dropped and a topic (source
  "From the calendar") is inserted in one transaction, the item's history gets a `cancelled` step and the audit log
  `editorial.calendar.to_topic`. Validation and ranking then plan it like any topic; the scheduled entry keeps the
  item's notes and target keyword. Not while paused, not without the SEO agent. User guide: Editorial calendar and
  Topic discovery history.
- **Files.** `src/lib/editorial/calendar-leftovers.ts` (new), `src/lib/editorial/pipeline.ts` (tick),
  `src/lib/editorial/topic-flows.ts` (commit keeps notes and keyword), Topics and Results source labels,
  `src/lib/user-guide.ts`; tests in `tests/editorial-calendar-leftovers.test.ts`.
- **Checks run.** vitest: editorial-calendar-leftovers (10 passed), all editorial-*, seo-*, calendar*, x-topics,
  article-quality, post-duplicates (passed except 3 in seo-integrations that fail on "The post is not valid", the
  same 3 fail locally on clean master). tsc, eslint on changed files, check-doc-ids.
- **After release.** The seven items from 7 Dec (systemd services and timers, Golden paths for new services, Prompt
  versioning and evaluation, Next.js caching, AWS Lambda cold starts, OpenTofu, Terraform & OpenTofu: what's new)
  leave the calendar on the first tick and appear under Topics → New; validation and the next ranking run (All valid
  topics) schedule the valid ones in the next free slots and draft them.
