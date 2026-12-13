## D-150 Topic discovery: X (only the endpoints the account may call), news, Search Console and ideas into merged topic candidates (2026-12-04)

- **Why.** The owner's brief asks for periodic discovery of news and article topics from X trends, RSS and sites,
  SEO data and existing content. It must use only the X endpoints the configured access level permits, filter spam,
  bots, promotion and duplicates, keep trend history, respect rate limits and never expose credentials. X must be one
  source, not the source of truth. Until now X was one counts call (D-140), and news went straight from a content
  flow to the calendar (#273).
- **Decision.**
  - **Flow.** A code flow `editorial_discovery_flow` in the agent (CRON_FLOWS, its own pod, no default schedule; the
    owner adds one). Steps:
    - **plan:** reads the switch, whether an X token is set, the last X capability check, the monthly budget, the
      sources and the open topics;
    - **x:** trends per place and, per query, post counts (growth) and recent posts (engagement), only where usable;
    - **news:** the content sources are fetched (the same ingest as news_ingest_flow), then their recent story clusters;
    - **seo:** Search Console gaps and content ideas;
    - **merge:** identical words, then by meaning with the embeddings model's own `cluster_join_cosine`
      (calibration.py), against this run and the open topics; then a site match through the retriever (0.86 = the
      desk's "covered" rule);
    - **store:** topics are written, then the run is finished.
  - **Where calls are made.** The web app makes every X request (callbacks `/editorial/discovery/*`) and stores
    everything. The agent never sees the token.
  - **X capability probe.** Settings → Topic discovery → Check X access, or Service status → X → Test. It asks each
    endpoint once and records what X answered:
    - endpoints: counts/recent, search/recent, trends/by/woeid, personalized_trends;
    - answers: available, rate_limited, not_permitted (403 not enrolled / 404), needs_user_context (403 unsupported
      authentication), no_credits (402), unauthorized (401), error.
    The answers are kept in setting `x_api_capabilities` with the rate-limit headers. Discovery refuses an endpoint the
    last check did not find usable. An X refusal stops X for the run and the other sources go on.
  - **Budget.** X requests from discovery and the probe count on `seo_sync_jobs` (`x_discovery`, `x_capabilities`,
    one row per run, updated per request). X topic spikes' monthly cap now covers all three (`X_REQUEST_JOB_TYPES`).
  - **Spam and quality.** Always dropped: possibly sensitive posts, promotional wording, fewer than three words besides
    links/tags/mentions, more than five hashtags, and copies of a kept post. Minimum followers, account age and
    engagement apply only when the owner sets them. Trends that are promotional or have no word are dropped.
  - **Storage** (migration 0069).
    - `seo_trend_snapshots`: one row per X request with counts, engagement sums, hashtags, filter tallies and top post
      ids/links. No post text.
    - `seo_topic_candidates`: unique fingerprint (sorted words without stopwords) plus `mergeInto` from the semantic
      merge. Holds sources, raw `signals` (previous values under `history`, last ten runs), `site_match`, and status
      `discovered`. A topic decided as rejected or expired stays decided when seen again.
  - **Settings.** Setting `editorial_discovery`, section Settings → Editorial calendar → Topic discovery (the SEO
    agent's module). Off by default; every number empty.
- **Not in this decision.** Scoring, selection, calendar entries and scheduling (topic ranking). Search volume and
  difficulty for new topics (DataForSEO lookups) also come with ranking, as an optional enrichment.
