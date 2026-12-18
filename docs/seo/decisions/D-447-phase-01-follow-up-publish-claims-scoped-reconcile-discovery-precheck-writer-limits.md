## D-447 Phase 01 follow-up, batch 1: publish-request claims, a scoped Calendar reconcile, a discovery precheck and the writer's limits upfront (2026-12-18)

Follow-up of the Phase 01 audit ([editorial-gap-analysis.md](../../engineering/editorial-gap-analysis.md)) and its
reconciliation ([phase-01-reconciliation.md](../../engineering/phase-01-reconciliation.md)). The owner asked on
2026-12-18 to fix the findings the 2026-12-17 review left open or partly fixed. This batch covers backlog rows 7, 11
(part), 13 (part) and 20. No migration, no new table, setting, route or dependency.

- **Row 7, G-RUN-6: publish requests carried out once.** `publishRequestsTick` (`src/lib/editorial/publication.ts`) ran
  on every web replica each minute, guarded per process only. Two replicas could both see the same request and call
  `publishNow` twice (the second refused by `publishNow`'s own checks, but with a duplicate attempt, log and audit).
  - Each request is now claimed by one worker with `claimWork` (a conditional insert in `setting`, the same mechanism
    as `claimRound`, D-340), key `editorial_publish_request_claim:<id>`, stale after 300 s so a crashed worker's claim
    is overtaken.
  - After the claim the row is re-read with the request time it was selected with; a request withdrawn or replaced in
    between is skipped. The claim is deleted in `finally` (`releaseClaim`).
  - The tick's result gains `skipped` (claimed elsewhere, or gone). Existing fields are unchanged.
- **Row 6, G-RUN-4 (reviewed, not changed).** `scheduleAutomatically` publishes before its conditional update, but a
  scheduled post is only set for a future slot and the existing take-back undoes it when the update loses. Kept as is.
- **Row 11, G-PERF-1 (part).** `createDraftFromItem` (`src/lib/seo-intel/calendar.ts`) reconciled the whole Calendar
  after creating one draft. It now reconciles only that item (`reconcileCalendar(id)`); the worker's tick still
  reconciles the rest. The Calendar list read is unchanged (it is bounded, and moving it to SQL paging is a larger
  change left for a later batch).
- **Row 13, G-PERF-2 (part).** The schedule dispatcher (`seo-agent/app/main.py`, `/schedules/dispatch`) started a pod for
  `find_content_topics_flow` every time it was due, even when no discovery source was due. `discovery_precheck`
  (`seo-agent/app/schedules.py`) now reads the existing discovery plan (`web.editorial_discovery_plan()`) and skips the
  start, with a reason, when discovery is switched off or no source is due. A forced run, an unknown plan shape or an
  error starts the run as before (fails open, as the other prechecks do). The finder stays off in production (owner's
  choice, 2026-12-15); this changes nothing there until it is switched on.
- **Row 20: the writer's limits upfront, linked sources count.** Drafts were refused by `check_document` for a missing
  focus keyword and for missing source references after the writer had spent its tokens.
  - `draft_requirements` (`seo-agent/app/flows/draft_topic.py`) tells the writer, before its first attempt, the same
    limits `check_document` enforces (title unless fixed, meta description, SEO title, the focus keyword word for word,
    a source for news and curated articles). Not added to a section rewrite, which does not go through those checks.
  - A news or curated draft that lists no source reference but links in its body to sources the research gave now keeps
    those sources (first-appearance order, the research's titles and publishers). A link to a URL the research did not
    give never counts, so no source is invented.

**Rollback.** Revert the squash commit. No data or schema to undo; a leftover `editorial_publish_request_claim:*` row
in `setting` is harmless and expires by staleness (it can be deleted).

**Tests.** `tests/editorial-publish-readiness.test.ts` (held claim skipped, stale claim overtaken, two concurrent ticks
publish once, claim released); `seo-agent/tests/test_console.py` (discovery precheck: skip, start, force);
`seo-agent/tests/test_research_drafting.py` (the note on a first draft and not on a section rewrite; linked research
sources kept; unknown links refused).
