## D-334 Search performance folds into Search & traffic, with a Visitors section (UI plan phase 4, 2026-12-15)

- **Why.** The approved jithendar.com UI and UX plan (owner: "Proceed with all phases") found four pages showing clicks
  and positions (Search & traffic, Search performance, Page insights, Visitor analytics), and Search performance
  repeating two Keywords views (Striking distance and Low CTR) as its last two tables.
- **What.**
  - Search & traffic (`/admin/traffic`) stays the overview. It gains what only Search performance had: Search Console
    clicks by device and by country, and the ten pages gaining and the ten losing the most clicks against the previous
    period (the Top movers card shows five). Then a **Visitors** section from GA4, read by the loader Visitor analytics
    uses (`visitorAnalytics`): sessions and organic sessions, sessions per day, channels, devices, countries, new vs
    returning and the top ten landing pages. Before a source has synced its sections say "Not measured yet"; a figure
    the source did not report is a dash. Nothing is estimated. (`src/components/seo/merged/TrafficSections.tsx`.)
  - Search performance's page and menu entry are removed. `/admin/search` is a permanent redirect (308,
    `permanentRedirect`) to `/admin/traffic`, query string kept (`searchPerformanceAddress` in
    `src/lib/legacy-ai-addresses.ts`, the D-312 pattern); old `/admin/seo/search` links go there in one hop.
  - Dropped, not moved, because they already live elsewhere: clicks and position per day (Search & traffic's Trends),
    Top pages (Page insights, sorted by clicks), Top queries (Keywords → All queries), "High impressions, low CTR" and
    "Positions 5–20" (Keywords → Low CTR and Striking distance), and its filter bar (page, query, category, device,
    country, search type: Keywords and Page insights have them). Search & traffic links to those views.
  - Page insights is unchanged. Visitor analytics stays (not more removed than asked); the Visitors section now shows
    most of it, and only Visitor analytics has its filters, every landing page (50) and views and engagement time.
  - The `searchPerformance` loader and `/api/admin/seo/search-console` are unchanged.
- No database migration. User guide (Search & traffic, Visitor analytics, Reports, menu overview) updated.
