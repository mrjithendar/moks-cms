---
name: seo-performance-analysis
description: Read Search Console, ranking and crawl data for the site or an article; find what changed, why, and which changes are worth making, using only the figures given. Use when search performance is analysed or SEO work is prioritised.
license: Proprietary
compatibility: crewai>=1.15 (MOKS CMS skill registry)
metadata:
  version: "1.0.0"
  owner: seo
  task-kinds: performance-analysis seo reporting
---

# SEO performance analysis

## Purpose
Turn search data into a short list of changes that will move clicks, with the evidence for each.

## Activation criteria
- Search Console, rankings, keyword or crawl data was given for the site, a section or an article.
- SEO recommendations must be prioritised or explained.

## Required inputs
- The figures: clicks, impressions, CTR and average position per query and page, over two comparable periods when given.
- Keyword data (volume, difficulty) and technical findings (indexing, crawl errors) when given.

## Execution instructions
1. Compare like with like: equal-length periods, same pages; note seasonality and data gaps.
2. Find the movement: queries and pages with the largest change in clicks; then explain it from impressions,
   position and CTR (fewer impressions = demand or visibility; lower CTR at the same position = the snippet).
3. Opportunities, from the reference below: striking distance, low CTR, decay, cannibalization, missing coverage.
4. Technical issues first when they block indexing: an unindexed page has no ranking to improve.
5. For each recommendation: the evidence (exact figures), the change, and the expected effect stated as a direction
   rather than a promised number.
6. Order by impact on clicks and effort; keep the list short.

## Constraints
- Every figure must come from the data given; never estimate missing values or invent benchmarks.
- Small numbers are noise: say when a change rests on too few impressions or clicks to mean anything.
- Correlation is not cause: say "coincides with" unless the data shows the cause.

## Expected output
What changed (with figures), why (the likely cause and its evidence), and the prioritised recommendations, each with
evidence, change and expected direction. In the task's format when it gives one.

## Error and escalation conditions
- The data is incomplete or the periods are not comparable: say so first and limit the conclusions.
- A sudden site-wide drop: flag possible tracking, indexing or manual-action causes before content causes.

## References
- references/opportunity-signals.md
