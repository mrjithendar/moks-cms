## D-140 X topic spikes: daily post counts from X API, calendar ideas only (2026-12-03)

- **What.** An optional daily job (`x_topic_counts`, `src/lib/seo-intel/x-topics.ts`) queries X API v2
  `GET /2/tweets/counts/recent` (`granularity=day`) for each topic configured in **Settings → Search & SEO → Data
  sources → X topic spikes**, compares the latest complete UTC day against the median of the preceding complete days,
  stores the counts in `seo_x_topic_counts` (migration `0053_seo_x_topic_counts.sql`), and adds an unscheduled editorial
  calendar idea (`source: "x"`) when a topic meets the configured spike ratio and minimum post count.
- **Counts only, never post text.** No posts, authors or user records are read or stored, keeping the feature outside
  the personal-data inventory and preventing unverified social text from entering prompts.
- **Token and budget controls.** `X_BEARER_TOKEN` is stored sealed via **Settings → Integrations → X API** (or the
  deployment environment). Off by default, with every numeric threshold starting empty (`hourUtc`, `spikeRatio`,
  `minPosts`, `monthlyRequestCap`) so nothing is scheduled or sent until configured. `monthlyRequestCap` hard-stops a
  run before crossing the UTC calendar month's request limit. Guide: [X_TOPICS.md](../X_TOPICS.md).
