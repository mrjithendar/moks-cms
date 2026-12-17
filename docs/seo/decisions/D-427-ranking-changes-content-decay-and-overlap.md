## D-427 Ranking changes, content decay and overlapping search intent (KAN-222, Phase 43, 2026-12-17)

- **Why.** Phase 43 (KAN-222): prioritise content refreshes from measured search performance and say why an article
  needs attention. Combine the stored Search Console, GA4 and DataForSEO data by canonical page, query, market, device
  and comparable windows; find sustained loss, volatility and cannibalisation while allowing for seasonality, sparse
  samples and ingestion gaps; note documented algorithm changes as possible correlations only; rank refresh
  suggestions with baseline, confidence, affected queries and reasons; reuse Calendar items and keep manual decisions.
- **What existed.**
  - `src/lib/seo-intel/rules.ts` `decayRule`: last 28 days against the 28 before (and a year-earlier comparison when
    present), fingerprint `content_decay` + article id or URL, rule keys `content_decay.28d_only` / `28d_and_yoy`.
    It does not look at ingestion gaps, treats a moved URL as a loss, and one bad window is enough.
  - `src/lib/seo-intel/ml.ts`: an STL decay model (`content_decay.stl`) from the seo-agent.
  - Cannibalization: the Keywords view and `cannibalizationFix` in `src/lib/seo-intel/keywords.ts` (link,
    consolidate, differentiate; never delete), and topic-validation overlap checks.
  - `seo_recommendations` with a unique fingerprint; `storeCandidate` refreshes a pending suggestion and leaves a
    reviewed one alone; `updateRecommendation` records a baseline at implementation and `post_metrics_28d` / `56d`.
  - Calendar content decisions (refresh / merge proposals on `seo_editorial_calendar`), the redirect manager
    (`src/lib/redirects.ts`, `redirect-manager.ts`), GA4 (`seo_ga4_page_daily`) and DataForSEO rank checks
    (`seo_serp_ranks`) tables, `seo_gsc_daily_totals` as the record of synced days.
- **Gaps.** No ingestion-gap check, no redirect merge, no requirement that the loss last, no volatility check, no
  algorithm-update notes, no market or device scope, no per-issue record linking a suggestion to its Calendar item,
  and no "before" window kept when a refresh is accepted.
- **Decision.**
  1. **Pure detector** (`src/lib/seo-intel/attention/detect.ts`, method `attention-v1`). Three windows of
     `windowDays` (default 28) ending on the latest synced Search Console day: a baseline and the windows after it.
     Pages are keyed by canonical path, following internal redirects (database redirects that are not `gone`, and the
     site's plain file rules; at most 10 hops, loop-safe), so an old and new address count as one page. Verdicts:
     `ingestion_gap` (more than `maxMissingDays` days in the windows without a completed sync: nothing is judged and
     no finding is made; gaps in the year-earlier windows only remove the seasonal baseline), `insufficient_data` (baseline below `minBaselineClicks` / `minBaselineImpressions`),
     `seasonal` (every later window lower, but the year-earlier windows fell as much), `sustained_loss` (every later
     window lower than the baseline by at least `dropRatio`), `single_dip`, `no_loss`. Volatility is the spread of the
     daily average position in the latest window (days with at least 5 impressions). Confidence starts high with a
     seasonal baseline and medium without one, and drops a level for volatility and for a thin baseline. Score
     combines lost clicks (log-scaled) and the drop, weighted by confidence. Markets and devices can be narrowed.
     Affected queries, the segment (market and device) that lost most, GA4 organic sessions and DataForSEO positions
     are attached as evidence when stored. Cannibalisation: two or more pages each above `cannibalMinShare` of one
     query's impressions (at least `cannibalMinImpressions`), with leader changes and the non-destructive action from
     `cannibalizationFix`.
  2. **Algorithm updates** (`attention/algorithm-changes.json`, zod-checked): a reviewed list in Git, **empty by
     default**. Each entry needs a source URL, reviewer and review date; no date or name was added from memory. An
     overlap is worded "Possible correlation only: the dates overlap. It is not evidence that the update caused the
     change."
  3. **One suggestion per issue.** A sustained loss uses the same fingerprint as `decayRule`, a shared query
     `cannibalization` + `attention` + query, so repeated scans refresh one pending suggestion and leave an approved
     or rejected one as decided. When the scan has judged a page (any verdict other than `insufficient_data`), the
     28-day decay rule's candidate for it is left out, so a moved URL, a seasonal change or a sync gap is no longer
     suggested by that rule. Volatility is recorded to watch, never suggested.
  4. **Issues** (`seo_attention_issue`, migration 0136, keyed by the fingerprint): kind, page, article, query, score,
     confidence, baseline, affected queries, reasons, annotations, the suggestion, the Calendar item, seen count, and
     the accepted refresh's before and after windows. Every scan is kept in `seo_attention_scan` (thresholds,
     threshold version, verdict counts, evaluations). An unseen open issue is resolved only by a scan without a gap.
  5. **Calendar reuse, no writing.** The issue links the article's latest Calendar item that is not dropped; the scan
     never creates a Calendar item, draft or edit, and never publishes. The proposed action says "Refresh, do not
     rewrite"; the expected impact starts "Not a forecast."
  6. **Accepted refresh.** Approving the suggestion records the before windows; after it is implemented and a full
     window has passed (`outcomes` job), the after window (clicks, impressions, position, missing days) is recorded.
     Both carry the note that this is an observation, not a measure of the refresh's effect, and no cause is claimed.
  7. **Controls.** Setting row `seo_attention` (pause, thresholds, threshold version) and `SEO_ATTENTION_PAUSED`
     (environment wins). The scan runs inside the recommendations job; admin API `GET/PATCH /api/admin/seo/attention`
     and `POST /api/admin/seo/attention/scan` (seoRoute: admin only, same origin, audited as `seo.attention.*`).
     Recommendations page: expandable "Pages that need attention" section with Scan now, Pause, Thresholds, Reset.
- **Rollback.** Pause new suggestions (button or `SEO_ATTENTION_PAUSED=on`): no suggestion is created or refreshed by
  the scan and the 28-day decay rule works exactly as before; existing suggestions, reviews and Calendar items stay.
  Reset thresholds returns to `2026-12-17.1`. Schema: `src/db/rollback/0136_seo_attention.down.sql` drops the two tables
  (suggestions in `seo_recommendations` stay).
- **Not wired / gaps.** No provider is called: the scan reads only stored Search Console, GA4 and DataForSEO rows, and
  DataForSEO stays behind its existing configuration (off unless configured). The algorithm-update list is empty until
  someone adds reviewed entries. The scan does not create Calendar items (to avoid starting writing automation), so an
  article with none shows "no Calendar item"; Plan in calendar stays manual. A rejected issue is not raised again under
  the same fingerprint even if the loss recurs (existing fingerprint behaviour, kept). Pending suggestions of resolved
  issues are not deleted. No metric or alert (the ticket does not ask for one). The STL model's suggestions are
  unchanged and are not merged with this scan.
- **Tests.** `tests/seo-attention.test.ts`: real decline, seasonal change, no seasonal baseline, missing sync, URL
  migration with and without a redirect, competing pages, single dip and sparse data, volatility, annotations (fixture
  entry; shipped list empty), market and device filters, ranking and cap; repeated scans give one suggestion per issue
  with Calendar reuse and no change to posts, Calendar or drafts; a rejection is preserved; accepted refresh before and
  after windows; pause (setting and environment), thresholds and reset; the decay rule replaced and restored; admin-only
  and audited API; migration 0136 up and down.
