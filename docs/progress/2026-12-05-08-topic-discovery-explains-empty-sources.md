## Topic discovery explains empty sources (D-174, 2026-12-05)

- **Why.** Review of topic discovery (owner, 2026-12-05): X had been idle since 12-04 with no reason shown, Search
  Console gaps were 0 in every run (and a failure would also have been 0), and every run row said manual / seo-agent.
- **What changed.**
  - `lib/editorial/discovery.ts`: the plan adds `x.useSpikeTopics`, `x.spikeTopics`, `news.sources`; seo-signals adds
    `notes` and `errors` (no more swallowed gap errors); `/finish` stores `notes` and takes trigger and actor from
    `seo_flow_runs`.
  - `lib/seo-intel/keywords.ts`: `contentGapsEmptyReason` (no data, no clusters, or the closest cluster's numbers).
  - seo-agent `flows/editorial_discovery.py`: a note per source that found nothing (run log + `/finish`); gap errors
    make the run `partial`.
  - `lib/editorial/overview.ts`, Topics page, Settings → Topic discovery: runs show their notes and "(scheduled)".
  - Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/DECISIONS.md` D-174.
- **Manual steps.** None. Runs before this change have no notes.
