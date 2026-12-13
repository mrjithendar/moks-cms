## D-173 DataForSEO runs say why they wrote nothing, name who started them and show their cost; one backlink snapshot a day (2026-12-05)

- **Why.** The first runs of the three DataForSEO flows (2026-12-05 04:42Z) all ended "done": Keyword volume and
  difficulty and Live Google ranks wrote 0 rows with no reason anywhere (nothing stale; no tracked keywords), Data sync
  named `seo-agent` instead of the admin who pressed Run now, the runs list said "no model calls" for a backlinks run
  that cost $0.05, and a second Run now stored an identical backlink snapshot 76 minutes after the first, so gained and
  lost compared with an hour earlier.
- **Nothing to buy is a note, not silence.** Following D-172's GA4 `no_data`: `dataforseo_keywords` with no stale query
  stays `succeeded` with `errorCode` `up_to_date` and a note (how many metrics are stored, the day the oldest fall due
  again). `serp_ranks` with no tracked keyword is `skipped` / `no_tracked_keywords`, like AI visibility's `no_prompts`;
  it buys nothing either way. Data sync shows such notes in grey (red stays for failed runs, amber for partial).
- **Run outcome.** A job flow whose job succeeded with a note ends with the note's code as its outcome ("up to date",
  "no data") instead of "done"; the runs list and the run page show the note (outputs.result.error, only for job
  flows: their result carries the job's correlation id).
- **Actor.** `POST /jobs/run` writes the flow run's actor (`seo_flow_runs.actor`) on a manual job's row; scheduled
  runs, and a run whose actor cannot be read, stay `seo-agent`. Chosen over sending the actor in the request: the run
  id the agent already sends is enough, and the agent needs no change.
- **Cost.** `/jobs/run` returns `costUsd` (the job's `detail.costUsd`); the flow keeps it in `outputs.result`, says it in
  the log, and the runs list shows "API $0.05" when the run made no model calls. It is not added to the run's
  `cost_usd`, which counts model spend only (budgets and the console's usage read it).
- **One backlink snapshot per UTC day.** A second backlinks run on a day still buys (a person asked for fresh data) but
  replaces that day's earlier snapshot, so gained and lost compare with the last different day. Refusing the second run
  was rejected: Run now would silently do nothing, and the cost is small.
