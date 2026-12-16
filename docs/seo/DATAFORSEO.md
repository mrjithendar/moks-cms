# DataForSEO: volume, difficulty, live ranks and backlinks

Search Console says how the site already performs. It cannot say how many people search for a query, how hard a query
is to rank for, where the site ranks for a keyword it has no impressions for yet, or who links to the site. DataForSEO
(pay as you go, no subscription for the first three) fills those gaps. The integration is off until a person turns it
on, and its spend is capped per month.

Code: `src/lib/seo-intel/dataforseo.ts`. Tables: migration `0030_seo_dataforseo.sql`. Settings: Settings → Data sources →
DataForSEO.

## What it buys

| Job | When | Endpoint | Writes | Shows in |
|---|---|---|---|---|
| `dataforseo_keywords` | daily, 2 h after the GSC sync hour; only queries whose metrics are older than `refreshDays` | DataForSEO Labs `keyword_overview/live` (≤ 700 keywords per request) | `seo_keyword_metrics` | Keywords: **Volume** and **KD** columns (sortable), CSV export, Tracked keywords |
| `serp_ranks` | weekly (`rankTracking.weekday`, `hourUtc`) | SERP `google/organic/live/regular`, one request per tracked keyword and device, `depth` results | `seo_serp_ranks` (one row per keyword, day, market and device) | Tracked keywords: live Google position, AI Overview badge, other SERP features and which link here (`owned_features`, D-358), top results |
| `backlinks` | weekly (`backlinks.weekday`, `hourUtc`); **off by default** | Backlinks `summary/live` + `referring_domains/live` (top 1,000 by rank) | `seo_backlink_snapshots`, `seo_referring_domains` (kept a year) | Backlinks page: totals, gained and lost referring domains |

- Keywords: the top `maxKeywords` Search Console queries by 90-day impressions, plus every tracked keyword. A query
  DataForSEO has no data for still gets a row (volume empty), so it is not bought again every day.
- Ranks: "position" is the organic `rank_group` of this site's best result; empty means not in the first `depth` results.
  Tracked keywords can be added on the Tracked keywords page, also ones the site has no impressions for yet.
- Backlinks: the Backlinks API has its own monthly minimum at DataForSEO. Switch `backlinks.enabled` on only once that
  subscription is active, or the job fails with DataForSEO's access error.
- All three use the market in Settings: `locationCode` (2840 United States, 2356 India, 2826 United Kingdom) and
  `languageCode`. Since D-351 (migration 0103) keyword metrics are keyed by query **and market**: changing the market
  buys the keywords for the new market and keeps the old market's rows; switching back finds them still fresh. Every
  reader goes through `keywordMetricsSql()` (`src/lib/seo-intel/keyword-metrics-sql.ts`), one row per query,
  the configured market's only (D-364: a keyword not yet bought for this market has no metrics until the job buys it).
- Ranks are checked on desktop. `rankTracking.mobile` (off by default) adds a mobile check per keyword; each is billed
  like the desktop one, so it doubles the job's cost. Desktop is checked first per keyword, so a budget stop mid-run
  leaves desktop complete. Readers that predate devices (strategy, research briefs, Tracked keywords) read desktop. Every rank and keyword-metric reader reads one market only, the configured one unless it is given another, with no fallback to another market (D-364).

## Runs that buy nothing, and who started a run

Each job runs as its CrewAI flow (`dataforseo_keywords_flow`, `serp_ranks_flow`, `backlinks_flow`, D-170). A run that
writes no row says why, on the job row (`error` + `error_code`, shown as a neutral note in Data sync), in the flow's run
log and under the run in AI & automation → Runs:

| Job | Nothing written because | Status / code | Run outcome |
|---|---|---|---|
| `dataforseo_keywords` | no stored metric is older than `refreshDays`; the note gives the count and the day the oldest are due again | `succeeded` / `up_to_date` | up to date |
| `serp_ranks` | there are no tracked keywords; the note says where to add them | `skipped` / `no_tracked_keywords` | skipped |

- `backlinks` keeps **one snapshot per UTC day**: a second run on the same day (Run now after the scheduled one, or
  twice by hand) still buys a snapshot but replaces that day's earlier one (`detail.replaced`, a line in the run log),
  so gained and lost keep comparing with the last different day.
- The job row's actor is the person who pressed Run now (the flow run's actor), not `seo-agent`; scheduled runs stay
  `seo-agent`.
- What a run cost (`detail.costUsd`) is on its Data sync row under the request count, in the flow's run log
  ("paid API calls $0.05"), and in AI & automation → Runs as "API $0.05" (these flows make no model calls).

## Cost control

- Every response carries DataForSEO's own `cost`; each job stores the sum on its row (`seo_sync_jobs.detail.costUsd`).
- `monthlyBudgetUsd` (default $5) is a hard cap per calendar month (UTC). Before each request the client checks the
  remaining budget against an upper estimate of that request and stops if it would cross the cap: the job ends
  `partial` with what it already wrote, or `skipped` if nothing was bought.
- Rough prices (DataForSEO's list prices; check theirs): keywords ≈ $0.01 per request + $0.0001 per keyword, so 1,000
  queries ≈ $0.12 per refresh; live SERP ≈ $0.002 per 10 results, so 20 keywords at depth 30 ≈ $0.12 a week; backlinks
  ≈ $0.07 per snapshot plus the subscription.
- Spend this month is on Integrations → DataForSEO and in the confirmation of every "Run now" button.

## Setup (a person)

1. Create an account at dataforseo.com, add funds and **complete the account verification** in the user panel
   (app.dataforseo.com). Until DataForSEO has verified the account, every data API refuses the requests (see
   Troubleshooting) although the login works. API Access shows the API login and password (not the dashboard password).
2. `KUBE_CONTEXT=<name> scripts/set-dataforseo-config.sh` (in the site's repository) merges `DATAFORSEO_LOGIN` and
   `DATAFORSEO_PASSWORD` into Secret `jithendar-com-env`. Restart the site.
3. Admin settings → Connections & AI → Integrations → DataForSEO → **Test connection**. It makes two free requests: the
   account (the login and the balance) and the API status (whether DataForSEO accepts data requests from this account).
4. **Configure** on the same row: tick **Enabled**, check the market and the monthly cap, save.
5. In the same panel, **Run now** on "Volume and difficulty". Volume and KD appear on Keywords once it finishes (the job
   line shows the last run; Data sync lists the job).

Rollback: untick Enabled (nothing more is bought). The tables are dropped only by the manual
`src/db/rollback/0030_seo_dataforseo.down.sql`.

## Troubleshooting

A failed job keeps DataForSEO's own reason on its row (`seo_sync_jobs.error`, shown on the job line and the
Integrations row). The site no longer turns every HTTP 401/403 into "refused the credentials".

| Reason on the job | Meaning | Fix |
|---|---|---|
| `DataForSEO 40104: Please verify your account before using the API…` | The login works, but DataForSEO has not verified the account; every data API answers HTTP 403. The account endpoint still answers, so a login check alone passes. | Finish the verification in DataForSEO's user panel, then Test connection and Run now again. |
| `DataForSEO refused the credentials (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD).` | HTTP 401 without a reason: the login or the API password is wrong (the dashboard password does not work for the API). | Run the script again with the API password from API Access, restart. |
| `DataForSEO 402xx: …` / `no funds left` | The balance is used up. | Add funds at DataForSEO. |
| `Monthly DataForSEO budget … reached` | The monthly cap in Configure stopped the job before a request. | Raise the cap, or wait for the next month (UTC). |
