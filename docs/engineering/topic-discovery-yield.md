# Topic discovery yield (Phase 04)

Why about 24 hourly runs of `find_content_topics_flow` a day put only one or two topics on the Editorial Calendar,
what changed in Phase 04, and what is left for the site owner to decide. Read with
[editorial-architecture.md](editorial-architecture.md) and [editorial-gap-analysis.md](editorial-gap-analysis.md)
(Phase 01).

Each statement is marked **Evidence** (read from production run records through the read-only MCP tools on
2026-12-15 around 15:15 UTC: `list_flow_runs`, `get_flow_run`, `list_news_runs`, `get_news_run`, `get_settings`) or
**Inferred** (a reading of the code or of the evidence that the records do not prove by themselves).

## What the run history shows

Window: 2026-12-13 13:00 UTC to 2026-12-15 14:00 UTC (about 49 hours).

| Stage | Observation | Kind |
| --- | --- | --- |
| Discovery runs | 50 cron runs, all succeeded. Most ended `nothing_found` or `nothing_new`. | Evidence |
| New topics | 10 topics created in the window: Dec 14 14:00 (1), 21:00 (3), Dec 15 01:00 (5), 03:00 (1). | Evidence |
| X | Skipped on every run: no searches and no trend locations are set. | Evidence |
| Search Console gaps, content ideas | Empty on every run that asked them. | Evidence |
| DataForSEO | Asked once a day with the same 7 seed keywords; mostly topics seen before (Dec 15 03:00: 13 topics, 1 created, 12 updated). | Evidence |
| Content sources (news) | Discovery's note read "No new or updated story since 2026-12-12 10:01 UTC" for about 52 hours. | Evidence |
| News ingest | 17 sources; 20 to 152 items read an hour; about 26 new items in the window, none from Dec 12 21:00 to Dec 14 13:00. | Evidence |
| GitHub release sources | Dec 13 08:00: all 11 GitHub release sources failed with "robots.txt of api.github.com does not allow fetching"; other runs got 304 Not Modified for the same sources. | Evidence |
| Why the GitHub outcome flips | A rate-limited `403` on `api.github.com/robots.txt` was read as "no robots.txt, allow", while a real disallow was read as a refusal; the robots cache is per web pod, so pods disagree. GitHub's robots.txt itself could not be fetched from this session. | Inferred |
| Scheduling | `schedule_topic_flow` runs started by an event scheduled exactly 1 topic each (ranked up to 5, selected 1): the live per-run cap is 1. | Evidence |

**Conclusion.** Discovery is supply-limited, not broken: few new feed items reach clustering, the GitHub release
sources are refused or unchanged, DataForSEO repeats static seeds, X has nothing to ask, and Search Console gaps and
content ideas are empty. What does get through is then scheduled one topic per run. Expecting a topic from every
hourly run is wrong: most hours have nothing new to find.

Hourly discovery and weekly content ideas: the hourly run imports content ideas when any wait; the weekly idea
generation had none waiting in the window (ideas empty on every run, Evidence), so it added nothing to discovery.

## What changed

1. **A run ledger on every execution.** The flow sends a `ledger` with `/finish` and keeps it in the run result:
   whether it was a Run now, sources enabled, due, asked and skipped (with each source's reason), provider cost per
   source and in total (only costs a provider reported, never estimated), failure reasons, the content-source
   counters of its ingest (items read, new, feeds unchanged, refused by robots.txt, failing), and `unaccounted`, the
   raw candidates the funnel could not place (0 when the funnel adds up). Runs with nothing due carry it too. The
   ledger is optional and parsed leniently, so older runs and a malformed ledger never fail `/finish`
   (`src/lib/editorial/discovery-ledger.ts`). Calendar → Discovery adds one sentence from it to each run's
   explanation. Together with the existing funnel (PR #523) and run records this covers the fields Phase 04 lists;
   run ID, trigger, times, created/updated, pending validation and valid-waiting were already recorded.
2. **Run now respects provider restrictions.** A source whose last failure was a rate limit, quota or budget refusal
   and whose back-off has not ended is marked `restricted` in the plan; Run now skips it with the reason instead of
   asking the provider again. Ordinary failures are still retried on Run now (`providerRestriction` in
   `src/lib/editorial/discovery.ts`).
3. **A new technology version is a new topic.** "Kubernetes 1.36 released" is no longer merged into "Kubernetes 1.35
   released" by meaning or by title similarity, in the flow's semantic merge, its merge into open topics, and the web
   app's near-duplicate title check (`versions_differ` / `versionsDiffer`). Titles without versions, or naming the same
   version, keep the old thresholds; no threshold was lowered.
4. **Robots.txt rate limits are temporary.** A `401`/`403` for robots.txt that carries `x-ratelimit-remaining: 0` or
   `retry-after` is treated like a `429`: a short temporary refusal, not "allow" (`src/lib/news/callbacks.ts`). The
   news ingest counts feeds refused by robots.txt as `sources_robots_blocked`.

## Not changed here

- Manual discovery ignoring a forced feed refresh, and discovery cursor advancement during concurrent ingestion: fixed
  in Phase 02 (#574, D-340); this change keeps that behaviour.
- The live per-run scheduling cap (1) and every other live setting.
- Declining articles, reader questions and competitor content: no adapter exists today (Phase 01 inventory); they
  belong to Phases 13 and 14.

## Owner decisions

- **GitHub release sources.** If `api.github.com/robots.txt` disallows the release API for generic agents, these 11
  sources will keep being refused under robots compliance. Options: replace them with the projects' release feeds on
  their own sites, or remove them.
- **X.** Add searches or trend locations, or switch X off, so it stops being "enabled but nothing to ask".
- **DataForSEO seeds.** The same 7 seeds return mostly known topics; rotating or extending them is the cheapest way
  to new keyword topics (it costs DataForSEO credits).
- **Scheduling cap.** 1 per run today; Phase 06 covers scheduling.

## Before and after

Before: the table above. After: not measurable until this change is deployed and has run for an equivalent 49-hour
window; compare created topics, `unaccounted`, robots-refused feeds and Run now skips from the ledger. No after
numbers are given here because none exist yet.

## Rollback

Revert the pull request. No migration: the ledger lives in existing JSON columns (`seo_flow_runs.outputs`,
`seo_sync_jobs.detail`), and older readers ignore it.
