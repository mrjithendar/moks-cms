## D-341 Visitor analytics folds into Search & traffic (owner's request, 2026-12-15)

**Asked.** The owner wrote "Remove visitor analytics". Search & traffic's Visitors section (D-334) already showed most
of the same GA4 data, so two pages repeated each other.

**Done.**

- Visitor analytics (`/admin/analytics`) is gone from the menu (SEO intelligence → Reports). Its address now opens
  Search & traffic at its Visitors section for good (308), with the query string kept, so a bookmarked filter still
  works (`src/lib/legacy-ai-addresses.ts` `visitorAnalyticsAddress`).
- What only Visitor analytics had moved into Visitors: the page, category, device and country filters (a form at the
  top of the section that keeps the period and comparison), the organic search sessions per day trend, and every
  landing page (up to 50) with engagement time per session and views. The top ten show; the rest fold under
  "Show N more landing pages".
- Those filters narrow every section of Search & traffic, as the same URL params already did; the section says so.
- No figure is made up: Not measured yet until GA4 has synced, a dash where GA4 reported nothing. No tabs.
- The data loader (`visitorAnalytics`) and its API route stay; Visitors and the MCP use them.
