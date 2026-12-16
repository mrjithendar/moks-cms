## D-353 News stories take the same path as other topics (Phase 05, 2026-12-16)

**Asked.** Phase 05 found that a content flow's news story skipped validation, ranking and the per-run cap (Phase 01
finding G-QC-1). The owner chose, on 2026-12-16, "Same path": news goes through validation and ranking like any other
topic, and may wait for the next run, rather than a fast lane with its own audit and daily cap.

**Found.** `newsScheduleToCalendar` (`POST /internal/seo-agent/news/schedule-calendar`) created a calendar entry with
a proposed slot (`createItemWithMeta`, fingerprint `news:<job>:<clusters>`) and started its draft at once
(`draftOrDefer`). The story was never a row in `seo_topic_candidates`, so the Editorial Strategist, the Search Console
gate, the twelve checks, the opportunity score (D-343), the ranking (`schedule_topic_flow`) and its per-run cap never
saw it.

**Done.**

- `src/lib/editorial/news-topics.ts` `addNewsTopic`: the story is stored through discovery's own intake
  (`saveCandidates`, D-178), so it follows the same rules as a topic `find_content_topics_flow` finds:
  - one source per story cluster (kind `news`, the cluster id as the item, as discovery records news clusters), plus
    one per article; a cluster seen before leads to the topic it already is, so a retried or repeated story joins that
    topic and is never added twice, and a news job's story and discovery's topic for the same cluster are one topic;
  - a title that repeats an open calendar entry or a recent article is kept under Topics → Invalid with the reason,
    without a model call;
  - `time_sensitive` is true for a news job and false for an article job, so the ranking, the slot lead and the
    collection (`news` or `blog`) follow as for any topic;
  - the ranking's own news signal `news_source_count` (distinct publishers), and the job's details under
    `signals.newsJob` (job, run, clusters, mode, output, author, the news ranker's score) for tracing.
- Then `validate_calendar_topic_flow` is started for the queue, as after a discovery run (no `candidate_ids`), so
  `schedule_after_validation` starts `schedule_topic_flow` when valid topics wait. A validation run already going is
  returned as it is; a topic it did not claim waits for the next run (each news run starts one). When validation cannot
  start (switched off, agent down), the topic stays new and is logged; nothing is lost.
- `newsScheduleToCalendar` keeps its route and request, so an older agent still works. It answers with the topic
  (`candidateId`, `outcome`: `validating`, `existing`, `invalid` or `skipped`) and the older fields empty (no date,
  post, draft or research run). A story the earlier path already put on the calendar (its old fingerprint) is answered
  as that entry, so a retried news run never adds it again.
- `seo-agent/app/flows/news.py` `_schedule_to_calendar`: records the web app's outcome (`validating` counts as handed
  on, not as a draft ready, so the run summary email does not report drafts that do not exist yet). An older web app's
  answer is read as before.

**Not changed (Phase 06 owns scheduling).** `schedule_topic_flow`'s ranking and cap, `scheduleCandidatesCallback` and
`scheduleCommitCallback` are untouched. Two follow-ups for Phase 06, recorded in the tracker: a news topic's calendar
entry is created with source `discovery` (the calendar's Source filter shows it there, not under News; the workspace
still shows it as news through `time_sensitive` and `brief.collection`), and the job's author (`signals.newsJob.author`)
is not used as the draft's owner (the automation actor is, as for every scheduled topic).

**Trade-off.** A news story can now wait for the next validation and scheduling runs, and the per-run cap (live
setting 1) applies to it too. That is the owner's choice: one set of quality checks for every topic.

**Rollback.** Revert the commit: the route creates calendar entries again. Topics stored meanwhile stay under Topics
and go through validation and scheduling as usual. No migration.
