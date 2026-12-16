## D-359 Topic cluster coverage in the Calendar, with an editorial action per cluster (Phase 14, 2026-12-16)

- **Why.** Phase 14 asks for topic cluster coverage, each recommendation tied to an editorial action, reports inside
  the Calendar, and no learning from thin data.
- **Already in place.** The keywords refresh groups Search Console queries into clusters (`seo_query_clusters`,
  D-21); Content gaps lists clusters with demand and no page in the top 15; Cannibalization lists queries split across
  pages. Neither said how much of a cluster the site already covers, nor whether the Calendar already plans for it.
- **What changed.**
  1. `src/lib/seo-intel/topic-coverage.ts`: per cluster over the last 90 days to the latest synced day, the queries,
     impressions and clicks, the share of impressions on queries whose impression-weighted position is 10 or better,
     the distinct pages and articles (`seo_url_map`) that showed, open Calendar items whose cluster or primary keyword
     is the topic, and the biggest queries off page one. Sorted by impressions off page one; paged in SQL.
  2. Minimum sample: a cluster is judged only with at least the content-gap minimum of impressions (Scoring & rules)
     and three queries. Ignored queries are left out.
  3. Action (pure `coverageAction`): an open Calendar item → Planned; 60% or more on page one → Covered; under 20% →
     Plan an article; otherwise → Plan a supporting article. Thresholds are constants beside the function.
  4. Calendar → Results → Topic coverage: the table, its own pager (`tcpage`), and "Add topic", which sends the
     cluster's biggest uncovered query through the Calendar's existing add-by-hand route, so it is validated like any
     topic. Nothing is created or changed without that press.
- **Not done.** No migration, no new job, no paid data. Coverage of topics the site has no Search Console impressions
  for at all still needs keyword research (the paid competitor gap is the owner's decision).
- **Rollback.** Revert the commit; nothing is stored.
