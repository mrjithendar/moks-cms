## D-304 Every discovery run explains where its candidates went (KAN-12, 2026-12-14)

- **Why.** The owner's discovery architecture (sources → candidates → deduplication → intent and relevance →
  opportunity scoring → validation → calendar → drafting → lab → approval → publishing → feedback) asked for a
  discovery performance dashboard: every run should say how many raw topics it found and where each went (exact and
  semantic duplicates, already covered, irrelevant, failed validation, valid, scheduled, remaining valid backlog).
  Runs kept only totals (topics, created, updated), so a run of 150 candidates that stored 5 could not be explained.
- **What exists (unchanged).** find_content_topics_flow (D-178) gathers X, news, DataForSEO, Search Console gaps and
  content ideas, merges by exact words and by meaning, against open topics and the site's coverage, and stores;
  validate_calendar_topic_flow decides valid / held / invalid with the reason and evidence; schedule_topic_flow
  ranks and schedules; editorial_feedback_flow measures at 7/28/56 days. No flow, name, review or approval step
  changes, and nothing new drops topics.
- **Change.**
  - Flow: counts each candidate once (`_count`): raw, no usable title, DataForSEO ideas with no search volume (now
    counted as candidates, still never stored), exact and semantic duplicates, merged into an open topic. `funnel_of`
    adds the web app's store answer (created; seen before = updated + repeated + known; already covered = published
    + covered) and up to 20 already-covered examples, and sends it to `/editorial/discovery/finish` as `funnel`.
    raw = unusable + noDemand + exactDuplicates + semanticDuplicates + seenBefore + alreadyCovered + created.
  - Web app: `/finish` keeps it on the run's `seo_sync_jobs` row (`detail.funnel`, optional: older agents still work).
    What happened to the run's new topics since is read live from `seo_topic_candidates.first_run_id`
    (index in migration 0097), not stored, so it never goes stale.
  - Outcomes (pure, `discovery-funnel-policy.ts` `bucketOf`): waiting, validation error, needs review (held),
    irrelevant (invalid with the validator's relevance or audience relevance score under 0.5), failed validation
    (other invalid; reason from the failing check: already ranks, low demand, not worth an article), sent to an
    existing article, rejected by a person, scheduled, remaining valid backlog, expired, deleted.
  - Admin → Editorial → Topic discovery (`/admin/calendar/discovery`): period totals, the funnel before and after
    validation, reasons with examples and evidence, each run (with an "adds up" check), one run's detail (`?run=`),
    and the architecture's stages with what does each today. Topics → Discovery runs links each run's funnel.
- **Not possible yet.** Competitor intelligence (no data source reads competitors' pages or rankings), reader
  questions (Ask the Blog and comments are not read by discovery) and GA4 as a discovery source (GA4 is read only for
  feedback). The page shows these stages as missing or partial. Runs from before this change show totals only.
- **Tests.** `seo-agent/tests/test_find_content_topics.py` (funnel_of; a run's funnel adds up);
  `tests/editorial-discovery-funnel.test.ts` (buckets, reasons, reconciliation, finish keeps the funnel, dashboard);
  `tests/editorial-views.test.ts` (the page renders).
