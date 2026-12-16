## D-399 Content ROI in Results: cost per organic click, conversions and decay per article and cohort (KAN-173, 2026-12-16)

- **Why.** Requirement 24 of the enterprise hardening epic (KAN-158). Results already had each article's AI cost
  (D-394) and its Search Console and GA4 windows (D-156, D-351), side by side but never combined, so the value of the
  AI pipeline was not measured.
- **Decision.** One read-only module, `src/lib/editorial/roi.ts`, fed by the rows `resultsView` already reads:
  - **Cost** is the article's AI cost so far (generation + refreshes, D-394's lineage rule). A floor, never an estimate.
  - **Clicks** are Search Console clicks in the measured first-28-day and first-90-day windows.
  - **Cost per organic click** = cost ÷ clicks, computed only when the window is measured, the article has a recorded
    AI cost and clicks > 0. Otherwise it says why: "no clicks yet" (measured, 0 clicks), "not measured yet" (window
    not synced), "no AI cost recorded" (hand-written, or before costs were recorded). Never 0, ∞ or NaN. The cost
    divided is the cost so far (refreshes included), the same for both windows.
  - **Conversions** are GA4 key events in the window: the events the owner marks as key events in GA4's own settings
    (Admin → Events), which `ga4_sync_flow` already reads per landing page (`seo_ga4_page_daily.key_events`). No new
    setting or sync: GA4 is where key events are configured. Without GA4 the figure is "GA4 not connected", not 0.
  - **Decay flag** is the site analysis's own content-decay finding for the article (`seo_recommendations`, category
    `content_decay`): decaying when the latest analysis refreshed a pending finding, or a person approved one not yet
    implemented. The analysis already uses the STL model (`seo_ml/decay.py`) when it is active and the 28-vs-28-day
    rule otherwise; the flag names which. No second decay verdict is computed. "Not analysed yet" before any analysis.
  - **Cohorts**: all, by source (an article counts under each place its topic was found, as the existing by-source
    breakdown), by category and by month published (UTC). A cohort's cost per click divides the cost of its measured,
    priced articles by their clicks; hand-written articles' clicks are not counted against AI cost.
- **Where it shows.** The Articles table in Results gains a Return column; Results gains one expandable "Content ROI"
  section with the cohort tables and an "Export cohorts CSV" button. The per-article CSV export gains the ROI columns
  at the end (existing columns keep their positions); `?kind=cohorts` exports one row per cohort. No menu item, tab
  or page.
- **No migration.** Read-only aggregation over existing tables, one indexed query added (`seo_recommendations` by
  article, `seo_recommendations_article_idx`).
- **Limits.** `get_overview` over MCP reports site-wide Search Console and GA4 KPIs, not Results; the per-article and
  cohort figures are read in Results or its CSV export (admin sign-in). A run linked to several items counts fully in
  each (D-394), so cohort costs can exceed the period's total.
- **Rollback.** Revert the pull request. Nothing is stored.
