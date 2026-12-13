## D-178 Topic discovery, validation and scheduling as three flows: find_content_topics, validate_calendar_topic, schedule_topic (2026-12-06)

- **Why.** Owner brief "Phase 5: topic discovery, validation and editorial scheduling" (2026-12-06) and the owner's own
  note (redesign, delete unused flows; find → validate → schedule, valid and invalid tabs). Owner answers: the discovery
  schedule is literally every minute (each run is a pod, D-114); the three old flows are replaced and deleted; DataForSEO
  is a source with a seed list, off while empty, on the shared monthly budget; the PR follows Phases 2–4.
- **Replaced and deleted.** `editorial_discovery_flow` → `find_content_topics_flow`; `topic_validation_flow` and the
  research part of selection → `validate_calendar_topic_flow`; `editorial_selection_flow` → `schedule_topic_flow`.
  Deleted with them: `topic_planning.py`, the Editorial planning and Topic validation crews and their two built-in
  skills, the callbacks `/editorial/ranking/score|plan` and `/editorial/validation/topics|result`, the web's TS scorer
  (`ranking-score.ts`) and `POST /api/admin/editorial/ranking/score`. Migration 0075 removes their schedules and
  catalogue rows; a schedule of the old selection flow now starts `schedule_topic_flow`.
- **One topic table, two statuses.** `seo_topic_candidates`: `status` new (was discovered) → scheduled, or rejected /
  routed / expired (`selected` goes); `validation_status` new / valid / invalid / held / failed. `title` and `summary`
  stay the original words; the validator's improved title, description, angle, audience and keywords sit beside them
  with its score, explanation, evidence and model metadata. Old rows: scheduled → valid; rejected, routed → invalid;
  researched-valid → valid; the rest are validated again.
- **Discovery** runs every minute; each source (X, DataForSEO, content sources, Search Console gaps, content ideas) has
  its own rate limit (the owner's interval; empty = every run, DataForSEO only with an interval) and failure back-off
  (1, 2, 4 … minutes, at most 6 hours) in `seo_discovery_sources`, so one failing source never stops the others.
  Ingestion is idempotent per source item (`seo_topic_source_items`); a repeat of an open calendar entry or a recent
  article, or a topic the site covers, is dropped. A run that asked nothing leaves no history row. It never
  validates, ranks, schedules or drafts.
- **Validation** uses the Phase 3 Editorial Strategist (D-175, tier cms-primary, which resolves to the service's alias)
  with the Phase 4 skills (content-research, seo-content-optimization; D-177). Claims are atomic (`FOR UPDATE SKIP
  LOCKED`) with a 30-minute lease; failed topics are retried after 15 min × 2^(attempts − 1), held ones after a day, at
  most three attempts. The Search Console facts are always evidence; D-161's rules apply on top only when the owner
  switches them on. A crash or timeout is `failed`, never a pass; evidence keeps only URLs the agent was given or
  fetched; search metrics come from the sources, never the model.
- **Scheduling** is deterministic Python (`app/topic_ranking.py`) with the brief's fixed weights (SEO opportunity 25,
  trending 20, audience 20, freshness 15, intent 10, editorial priority 10), log-scale normalisation against the batch,
  freshness half-lives (24 h news, 14 days evergreen) and duplicate penalties. These weights and half-lives are the
  brief's and documented constants, not settings; the owner keeps category priorities and a cap below five. At most
  five topics per run, claimed atomically; slots under the publishing settings count dated calendar entries too, so
  no two topics share a slot. Unselected topics stay valid. Nothing is drafted: the old plan callback started writing at
  once; now writing starts at the preparation lead (editorialTick) or by a person, until Phase 6.
- **Chain on the workflow engine (D-176).** Event triggers: validation after a discovery run that left topics waiting,
  scheduling after a validation run that left valid ones (not after a person's single Validate). The web app reports
  no pending topic while a validation run holds live claims, so an every-minute discovery queues at most one
  validation run. Discovery and scheduling are declared retryable (idempotent); scheduling has no model or moks-rag
  credentials.
- **UI only where needed.** The Topics view gets tabs by validation status (New, Valid, Invalid, Held, Failed, On the
  calendar, Rejected) and Validate / Schedule / Add anyway; Topic discovery gets the DataForSEO seeds, per-source
  intervals and source state; Topic ranking shows the fixed weights; Topic validation loses its research switch.
- **The topic model (D-156)** now trains over the six factors against the fixed weights; it is reported, never used to
  rank (the brief asks for deterministic ranking).
- **Fix (after #340/#342).** Live runs revealed that all-`null` default intervals left `next_due_at = NULL` and ran every
  source every minute. `DEFAULT_DISCOVERY_SETTINGS.intervals` now defaults to `news: 60`, `ideas: 60`, `x: 360`,
  `gsc: 1440`, `dataforseo: null`; `merge()` applies those defaults when legacy saved settings omit `intervals`; an
  explicit `null` interval is now skipped on scheduled runs (still runnable via manual Run now for non-paid sources);
  and existing `seo_discovery_sources` rows with `last_attempt_at` and `next_due_at IS NULL` respect the effective
  interval immediately. `discoverySeoSignals` now excludes `seo_content_ideas` already recorded in
  `seo_topic_source_items` (`source = 'content_idea'`) with an explicit note when all waiting ideas were already
  imported. `desk.ingest()` and `find_content_topics.news()` short-circuit empty `dedupe`/`classify` (and empty
  `news_runs`) when no content sources are due and no unclustered/stale-embedding backlog exists, and empty `news` runs
  do not advance `last_success_at`. `find_content_topics.dataforseo()` now records its skip reason via `_note()` as well
  as `_skip()`. Every-minute scheduled pod dispatch stays unchanged pending owner confirmation of the pod-churn vs.
  `pendingValidation` recovery trade-off.
