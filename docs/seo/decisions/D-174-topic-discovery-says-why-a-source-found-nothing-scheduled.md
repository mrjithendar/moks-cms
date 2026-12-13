## D-174 Topic discovery says why a source found nothing; scheduled runs recorded as scheduled (2026-12-05)

- **Why.** The owner asked (2026-12-05) "as of now Topic discovery coming from twitter only right?". Not so, but
  the runs could not show it. X had made no request since 2026-12-04 08:53 because Topic discovery had no searches and
  no places, and "Also search the X topic spikes topics" was off (14 topics in X topic spikes). Search Console gaps had
  given 0 in every run because the site's 317 queries never form a cluster with 50 impressions in 28 days that ranks
  below 15. A gaps failure would also have shown as 0 (`contentGaps(...).catch(() => [])`). Every run row said
  `manual` / `seo-agent`, though most came from the schedule.
- **Notes, not silence** (as D-173 does for DataForSEO jobs). A source that is on and finds nothing records one
  sentence: the run log line (`discovery_source_empty`) and `detail.notes` on the run's `seo_sync_jobs` row, per source
  (`x`, `news`, `gaps`, `ideas`). Topics → Discovery runs and Settings → Topic discovery → Runs show them. A source the
  owner switched off gets no note (that is a choice, not a finding).
- **Where the reasons come from.** The plan now says whether the spike topics are used and how many there are
  (`x.useSpikeTopics`, `x.spikeTopics`) and how many content sources are on (`news.sources`). seo-signals returns
  `notes` (gaps: `keywords.ts contentGapsEmptyReason`, the closest cluster's numbers and where the minimum is set;
  ideas) and `errors`. The agent keeps an older web app's answers working: a missing field means no note.
- **A gaps failure is an error.** It goes to the run's errors, so the run ends `partial` with the message, instead of 0.
- **Trigger and actor.** `/finish` reads `seo_flow_runs` by the run id. A `cron` run is `schedule` / `seo-agent`; any
  other is `manual` with the run's actor (as D-173 does for job flows); an unknown run stays `manual` / `seo-agent`.
- **Not in this decision.** New sources (DataForSEO trends, Google News, keyword ideas), and any change to the gap
  minimum or X settings: those are the owner's.
