## D-194 News tables pruned again; dead style-review button removed (KAN-29, KAN-30, 2026-12-13)

- **Asked.** Two of the open items D-190 found and left for the owner (Jira KAN-23 follow-ups): (a) since migration 0054
  removed `news_dispatch_flow`, nothing prunes the news run logs and source items; (c) the Content profiles page still
  shows a "Run style review" button whose route answers 410.
- **Done (a).** `src/lib/news/retention.ts` `pruneNews` runs in the daily SEO retention job (`runRetention` in
  `lib/seo-intel/jobs.ts`), with the same rules as the agent's old `prune`: `news_run_logs` older than the news setting
  "Keep content flow run logs (days)" (`log_retention_days`), and `news_items` / `news_candidates` older than "Keep
  unused source items (days)" (`item_retention_days`), except an item or candidate whose cluster has an article, and an
  item with a label (the topic classifier trains on labels). Both settings were already on the Content settings pages
  and still hold their values (defaults 90 and 180 days); nothing new to set. The job's detail now has
  `news: {logs, items, candidates}`. No migration.
- **Done (c).** `StyleReviewButton` and its use on Profiles & playground are gone, and the page no longer says proposed
  versions come from a weekly review. The 410 stub in `lib/news/agent.ts` and the POST route stay, as D-190 kept them
  for old clients. `docs/news/JOBS.md` says the weekly style review was removed.
- **Not changed.** D-190 (b), the agent's `draft_story` / `make_cover` chain, is part of the `new_article_flow`
  retirement (KAN-28).
