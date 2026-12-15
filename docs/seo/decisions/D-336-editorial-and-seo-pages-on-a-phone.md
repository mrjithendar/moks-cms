## D-336 Editorial and SEO pages polished for a phone: one strip of figures, folded sections, one box of rows (UI plan phase 5a, 2026-12-15)

**Asked.** The owner approved the site-wide UI and UX plan and asked for every phase ("Proceed with all phases",
"Expedite progress", "You go with your recommendations"). Phase 5 is page-by-page polish; this part covers the
Editorial and SEO intelligence pages. Phase 3 and phase 5b (AI & automation, Administration) are separate work.

**Found.** On a 390px screen: Post insights stacked four stat cards and about fourteen open sections; the media
library showed a large drop zone, up to three notice boxes, the AI alt-text box and the filters before the first file;
Categories, Messages, Bookings and Comments drew a framed card per item; Content analytics drew up to eight identical
empty cards; Article index and Promotion could show three or four banners in a row; the review page's summary bar
stuck under the site header; Content opportunities had eleven category chips and printed raw JSON for its before and
after figures; chart axis labels were SVG text that shrank to about 6px; AI visibility had a box and a tiny chart per
assistant with 10px text; Backlinks listed environment-variable names instead of a way to connect DataForSEO.

**Decided.**

- New shared pieces: `StatStrip` (a page's figures in one framed strip, two per row on a phone), `FoldSection` (a
  section folded under its heading), `Notices` (several notices in one banner) and `FilterSelect` (a long filter-bar
  group becomes one drop-down below 640px; `FilterBar` uses it for groups of more than five values).
- Dashboard: Sign-ins joins the Failed sign-ins card. Post insights: one strip; every section after Proposals folds
  (Issues and Body open when a line is linked). Media: one "Upload files" button opens the uploader in place (paste or
  drop anywhere still works and opens it; `?upload=1` opens it, used by the Dashboard's Upload media); the notices
  and the AI alt-text run are one line each in one box; the list view is cards on a phone. Generate scrolls to the
  job after Generate on narrow screens.
- Categories, Messages, Bookings and Comments: one box with divided rows; New category folds; the Bookings notice has
  its own spacing; the discussion settings show on Discussions only; ConfirmForm removals kept. Tags: the rename form
  stacks on a phone. Editorial settings sub-pages: sections start folded on a phone, open from 640px.
- Content analytics: filters fold (FilterFold with chips), one strip, and everything with nothing to show yet is
  listed once in a "Not measured yet" box. Promotion and Article index: their notices in one banner.
- Review: the draft's summary bar and the queue's selection bar stick below the site header (`top-chrome`), as the
  editor's bar does.
- Content opportunities: each item shows the problem and the proposed action; Details holds the impact, how it was
  decided, the evidence as plain figures with period, source and basis, and before/after figures in words.
- Site audit: severity and check are the standard filter bar. Internal links: one strip, sort as a drop-down.
- Charts (`TrendLine`, `SyncedCharts`, `TrendChart`): axis labels are HTML at 12px beside and under the drawing.
- AI visibility: one table of assistants and one weekly trend of all assistants together (answers summed per week;
  a week without answers is a gap, not a zero). No text under 12px there, in the keyword table or on media badges.
- Redirects: one strip; Add a redirect opens in place (open while editing or after a refused save). Backlinks: a
  "Connect DataForSEO" button to Integrations → DataForSEO, and the strip.

**Verified, no change needed.** Dashboard and Stat grids are already two columns on a phone (`data-stat`, D-331);
calendar filters and every admin input are 16px on a phone (globals.css, D-331); Keywords and Content gaps filters
already fold (KeywordFilters, D-332); the Internal links header was shortened in D-332.

**No fake metrics.** Every figure comes from the same data as before; the AI visibility trend adds the stored
answers per week, and nothing is estimated. No setting, no migration.
