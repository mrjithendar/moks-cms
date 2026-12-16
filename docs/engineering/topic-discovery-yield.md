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

## Production readiness review (2026-12-15, after #575)

Read from production through the read-only MCP tools (`get_settings`, `list_flow_runs`, `get_flow_run`) between 19:45
and 20:30 UTC, after #575 was deployed (16:09 UTC). The owner switched `find_content_topics_flow` off around 15:54 UTC;
its last run was 14:00 UTC, so no run exists with #575's code. Nothing below was changed in production: every setting,
provider credit and switching discovery back on is the owner's decision.

### What the review found

| Area | Live state | Kind |
| --- | --- | --- |
| X searches | Discovery has no searches (`x.queries` empty) and does not reuse the spike topics (`useSpikeTopics` off), so X is skipped on every run. | Evidence |
| X spike job | Switched on with 14 curated topics, daily at 01:00 UTC; `x.monthlyRequestCap` 500. | Evidence |
| X request budget | The cap covers the spike job, discovery and the capability probe together (`X_REQUEST_JOB_TYPES`, `x-topics.ts`). The spike job sends one count request per topic per run, so 14 topics a day use about 420 to 434 of the 500 a month. Discovery sends two requests per query (counts, then recent posts) each time X is due (every 360 minutes, 4 times a day). | Code: Evidence. Monthly use: Inferred (the month's request total was not read) |
| X trend locations | None set (`x.woeids` empty). | Evidence |
| DataForSEO | 7 seeds, one `keyword_ideas/live` request a day with all seeds, ordered by search volume, 15 ideas kept (`maxIdeas`); budget $50 a month, US English. The request's upper-bound estimate is about $0.0116 ($0.0101 + 15 × $0.0001, `EST` in `dataforseo.ts`), about $0.35 a month. Dec 15 03:00: 13 topics, 1 new. | Settings and code: Evidence. Monthly cost: Inferred |
| Why the same ideas come back | Ordered by volume and cut to 15, the broad seeds "devops" and "aws updates" bring the highest-volume ideas every day, so the narrow seeds rarely reach the 15. No seed covers AI agents beyond "litellm kubernetes", nor security or MLOps, though the category priorities rank ai-agents 90, ai-engineering 85, cybersecurity 65 and mlops 60. | Inferred |
| GitHub release sources | 11 sources on `api.github.com`; refused on days its robots.txt refuses them (see above). | Evidence |
| Project feeds | Istio news (istio.io robots.txt disallows only `/v0.*` and `/v1.*`), Prometheus blog (no robots rules), Argo blog on Medium (`/feed` not disallowed), PyPI per-project release feeds (`/rss/` not disallowed) all answer with valid feeds. PyPI's crewai feed lists 40 uploads, 27 of them dev builds, and names each release by its bare version. | Evidence (fetched 2026-12-15) |
| Content ideas | Every hourly run noted that the one waiting idea was already imported; the weekly idea generation added nothing new. | Evidence |
| Scheduling cap | `ranking.selection.maxPerRun` 1; editorial publishing is paused by the owner since 16:28 UTC ("budget constraints"). | Evidence |
| Search Console gaps | `gapMinImpressions` 50 over 28 days with position below 15. Dec 15 03:00: the largest cluster below 15 has 18 impressions; 4 clusters reach 50 but already rank in the top 15. | Evidence |

### What this change does (code)

- A `github_releases` source may now be any release feed. With RSS or Atom it skips titles that name a dev or
  pre-release version (`1.15.52.dev20261212`, `2.0.0rc1`, `v1.36.0-alpha.1`, `0.4.0b2`), as the GitHub API path skips
  flagged pre-releases, and a bare version is named after the project in its link (`crewai 1.15.51`), so clustering
  and relevance see what was released (`seo-agent/app/news/feeds.py`). Measured on the live PyPI feeds on 2026-12-15:
  crewai 40 items to 13 releases, mcp 40 items to 34.
- The starter list replaces six GitHub API sources with the projects' own feeds: Istio news, Prometheus blog, Argo
  project blog, and PyPI release feeds for langchain, crewai and mcp; it adds the PyPI feed for litellm. Kubernetes,
  Terraform, Kong, Grafana and the MCP TypeScript SDK stay on the GitHub API (no verified alternative). Importing
  starters only adds missing URLs, disabled; nothing already in `news_sources` changes.

No threshold, duplicate rule, provider limit or live setting changed.

### Owner decisions

| # | Decision | Recommendation | Cost |
| --- | --- | --- | --- |
| 1 | Enable the new project feeds | Import starter sources (Content sources), enable Istio news, Prometheus blog, Argo blog and the four PyPI feeds, and disable the matching GitHub API sources (istio/istio, prometheus/prometheus, argoproj/argo-cd, langchain-ai/langchain, crewAIInc/crewAI, modelcontextprotocol/python-sdk). | None |
| 2 | X searches for discovery | Leave `useSpikeTopics` off: 14 topics × 2 requests × 4 runs a day is 112 requests a day, which would use the 500 cap in under 5 days and starve the spike job. If X should feed discovery, set two searches (for example MCP & AI Agents and Kubernetes & EKS) with the X interval at 1440 minutes (120 requests a month) and cut the spike topics to 10 (about 300 a month), which stays under 500. Otherwise switch X discovery off so runs stop reporting it as idle. | X credits |
| 3 | X trend locations | Leave empty. Location trends are general (sports, politics) and nearly all would be dropped as irrelevant, at one request per location per run. | X credits if set |
| 4 | DataForSEO seeds | Replace "devops" and "aws updates" with specific seeds for the higher-priority categories, for example "mcp server", "ai agent framework", "kubernetes security" and "llm inference kubernetes" (9 seeds). It is still one request a day, so the cost stays about the same; changing the seeds makes the next run ask again. | DataForSEO credits (unchanged per day) |
| 5 | Content ideas | Leave as is while editorial is paused for budget; idea generation uses the LLM budget. | LLM budget |
| 6 | Scheduling cap | Keep 1 per run while editorial is paused; Phase 06 covers scheduling. | None |
| 7 | Search Console gaps | Keep `gapMinImpressions` at 50. Lowering it to 15 or 20 would turn clusters of a handful of searches into topics; Phase 04 says not to weaken quality thresholds automatically. Revisit when the site's impressions grow. | None |
| 8 | Switch discovery back on | Needed for any after-numbers (below). | Provider credits as above |

**Owner's answer (2026-12-15 20:15 UTC):** "Do all the recommended stuff". Decisions 1, 2 and 4 are applied by
migration 0109 (D-372): project feeds on and the six GitHub API sources they replace off, the four new seed keywords,
the two X searches with X asked every 1440 minutes, and 10 spike topics. Decisions 3, 5, 6 and 7 keep things as they
are. Decision 8, switching discovery back on, stays with the owner.

### After-numbers: measurement plan

Not measured: discovery has not run since 14:00 UTC on 2026-12-15, so no run carries #575's ledger. Once the owner
switches discovery on, compare the first 49 hours with the window above (2026-12-13 13:00 to 2026-12-15 14:00 UTC:
50 runs, 10 topics created). From each run's ledger and funnel: runs by outcome, topics created and updated, sources
asked and skipped with reasons, feeds refused by robots.txt and failing, provider cost per source, `unaccounted`
(expected 0), and Run now skips for restricted providers. Record which owner decisions above were applied before the
window starts: with none applied the comparison shows the code change alone; with decisions 1 and 4 applied it shows
the supply change too, and the report must say so.

## Rollback

Revert the pull request. No migration: the ledger lives in existing JSON columns (`seo_flow_runs.outputs`,
`seo_sync_jobs.detail`), and older readers ignore it.
