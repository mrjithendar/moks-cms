# X topic spikes (D-140)

Once a day, the site can check how many posts on X matched each of the publication's topics over the last seven days and
flag topics whose latest complete UTC day jumped well above their recent median. When a topic spikes, it becomes an
unscheduled idea on the editorial calendar (`source: "x"`). Nothing is drafted, scheduled or published automatically, and
no post text is ever read — counts only.

Code: `src/lib/seo-intel/x-topics.ts`, `src/app/api/admin/seo/x-topics/run/route.ts`, `src/lib/seo-intel/calendar-auto.ts`
(`addXSpikeIdeas`). Table: migration `0053_seo_x_topic_counts.sql`. Token: **Settings → Integrations → X API**
(`X_BEARER_TOKEN`). Topics and thresholds: **Settings → Search & SEO → Data sources → X topic spikes**. Status and
**Run now**: **Settings → Search & SEO → Search Console & GA4 → X topic spikes**.

## How it works

1. For each topic line (`Label | query`, or a bare search query, max 512 characters), the `x_topic_counts` job calls
   X API v2 `GET https://api.x.com/2/tweets/counts/recent?query=...&granularity=day` with `Authorization: Bearer <X_BEARER_TOKEN>`.
2. X returns daily buckets for the last seven days. Partial first and last buckets are excluded; the latest complete UTC
   day is compared against the median of the complete days before it (a quiet baseline of 0 counts as 1, so 0 → 40 has
   ratio 40).
3. Each topic's latest complete day is upserted into `seo_x_topic_counts` (retained for `sync.retentionMonths`, same as
   Search Console and GA4 daily rows).
4. A topic is a spike when `x.spikeRatio` is set, `ratio >= x.spikeRatio`, and (if `x.minPosts` is set)
   `posts >= x.minPosts`.
5. Spikes become unscheduled editorial calendar ideas (sorted by biggest ratio first, capped by `PER_SOURCE` and
   `OPEN_CAP`, deduplicated to at most one idea per topic per UTC week). Because X returns counts rather than reasons,
   each idea's brief notes the count jump and reminds the writer to verify what happened before writing.

## Cost control

- X bills each `tweets/counts/recent` call to the developer account's credits — one request per configured topic per run.
  Set a spending limit in `console.x.com → Billing`.
- `x.monthlyRequestCap` is a hard cap on requests sent in the current UTC calendar month (counted from
  `seo_sync_jobs.api_requests`, including refused requests). A run stops before crossing the cap: it ends `partial` with
  what it already checked, or `skipped` (`budget`) when no room remains. Setting `0` sends nothing; leaving it empty
  imposes no cap in moks-cms.
- `401`/`403` (`auth`), `402` (`quota`), `429` (`rate_limited`) and network errors stop the run immediately instead of
  repeating failing calls; `400` (`bad_query`) records the rejected topic and continues the remaining topics.

## Setup (a person)

1. In `console.x.com`, open your app → **Keys and tokens** → copy the app-only **Bearer Token** (the OAuth 2.0 Client
   ID/Secret and Consumer API keys are not used). Set a spending limit under **Billing**.
2. Save the token in **Settings → Integrations → X API** (`X_BEARER_TOKEN`, encrypted in the database, never shown
   again), or provide `X_BEARER_TOKEN` in the deployment environment.
3. Open **Settings → Search & SEO → Data sources → X topic spikes**:
   - Tick **Enabled**.
   - Enter one topic per line under **Topics** (e.g. `Kubernetes | kubernetes OR k8s -is:retweet lang:en`).
   - Set **Hour Utc** (`0–23`) for a daily check, or leave empty for **Run now** only.
   - Set **Spike Ratio** (e.g. `2` for double the recent median) and optionally **Min Posts** and **Monthly Request Cap**.
4. Open **Settings → Search & SEO → Search Console & GA4 → X topic spikes** to view monthly request usage, latest counts,
   or trigger **Run now**.

Rollback: untick **Enabled** (nothing more is sent). The table is dropped only by the manual rollback
`src/db/rollback/0053_seo_x_topic_counts.down.sql`.
