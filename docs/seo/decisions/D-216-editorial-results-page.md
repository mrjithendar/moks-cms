## D-216 Editorial → Results: headline figures, filters, a predicted-against-measured chart and a sortable table (2026-12-13, KAN-64)

- **Problem.** The Results view (D-156) was text: the one number that says whether the topic score works (the rank
  correlation) sat in a sentence, there were no filters or sorting, each window cell crammed clicks, impressions,
  position and sessions into one line, an article linked only to its public page, "not yet" never said when a window
  would be measured, the breakdowns showed even with one group, the topic-model table was technical and always open,
  and nothing could be exported. The owner approved the KAN-64 plan (subtasks KAN-84–87) on 2026-12-13.
- **Decision.**
  - **All numbers come from `lib/editorial/feedback.ts`.** `resultsView(query)` filters `feedbackSummary()`'s rows and
    returns the sorted articles, the headline figures (`resultsKpis`), the breakdowns (the same `group()` as before, on
    the filtered rows), the flags and the filter options. The page and the CSV export only lay it out. Nothing is
    estimated; a window still empty stays empty.
  - **Address:** `?period=30|90|365|all` (published within), `source` (any place the topic was found, as By source
    counts it), `category` (`none` = no category), `collection`, `metric=clicks|impressions|position|sessions` (what the
    three window columns show), `sort=published|title|predicted|d7|d28|d56`, `dir=asc|desc`. Unknown values fall back to
    the defaults (all time, clicks, newest first). Articles with no value in the sorted column always come last.
  - **Headline figures:** articles published, measured at 28 days (with the next 28-day measurement date), mean clicks
    per article and mean position over the 28-day windows, prediction agreement and the topic model in use.
  - **Agreement in words** (my thresholds): Spearman ρ ≥ 0.5 "Good", ≥ 0.2 "Weak", below (or negative) "None"; with
    fewer than three articles it says how many it has.
  - **"Next measured on <date>":** a window's last day is counted as `captureTopicOutcomes` counts it (from the day
    after publication); the date shown is the day after it. When that day has passed and the window is still empty,
    the cell says it waits for data through the last day (Search Console, or GA4 when connected, has not synced it).
  - **Better than predicted / Below prediction** (my rule): among the filtered articles with a score and 28 days of
    clicks (at least three), ranked by each; "better" is predicted in the bottom third and measured in the top third,
    "below" the reverse. It is a badge in the Predicted column and a `vs_prediction` column in the CSV.
  - **Chart:** one series (site accent) scatter of predicted score against 28-day clicks, server-rendered SVG like
    `components/seo/Charts.tsx`: recessive grid, 8 px dots with a 2 px surface ring, a larger hit target with a hover
    title, each dot a link to its table row (the table is its table equivalent). Fewer than two points: a sentence.
  - **Links per article:** the public page, its calendar item (`/admin/calendar?phase=all#item-<id>`), its topic
    (`/admin/calendar/topics?status=all&q=<title>`, only when it came from a discovered topic) and the post editor.
  - **Breakdowns** By source and By category are bar lists of mean 28-day clicks (articles, measured, position and
    predicted in the hover), drawn only when there is more than one group. **Topic models** are a closed `<details>`,
    each model in words ("v3 beat your weights by 0.040 AUC, active").
  - **CSV export:** `GET /api/admin/editorial/results/export` with the page's address, admins only (`seoRoute`, 20 per
    10 minutes), every number of every window, formula-safe cells as in the keywords export.
- **Not changed:** how outcomes are captured, the windows, the topic model and its training (D-156).
