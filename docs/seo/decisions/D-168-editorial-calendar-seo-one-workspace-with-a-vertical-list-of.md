## D-168 Editorial calendar → SEO: one workspace with a vertical list of views and tools, filters as chips, no rows of tabs (2026-12-04)

- **Why.** The owner's brief: the SEO pages under the Editorial calendar had three rows of navigation (the calendar's
  tabs; Keywords · Recommendations · Content audit · Internal linking · Content analytics; Keywords' eight views), and
  Recommendations' status and category were more rows of links. Wanted: a vertical secondary navigation, sticky on
  desktop, a select on phones, filters presented as a filter bar, nothing lost.
- **Decision.**
  - `src/lib/seo-workspace.ts` is the list: under "Keywords" the eight views of Keyword opportunities (All queries,
    Striking distance, Low CTR, Rising, New, Lost / declining, Cannibalization, Content gaps; their names and
    descriptions moved here from the page) and Tracked keywords; under "Content" Recommendations, Content audit,
    Internal linking and Content analytics. Every entry keeps its address; a keyword view's link keeps the page's
    filters and starts page, sort and view over, as the view tabs did. A test keeps the list in step with the views the
    page knows (`VIEWS`).
  - `components/editorial/SeoWorkspace.tsx`: the calendar's tabs (SEO open) and the list beside the page. The list is
    D-166's navigation made generic (`components/editorial/WorkspaceNav.tsx`, `WorkspaceLayout`): Content settings
    uses the same component, so both workspaces look and behave alike (sticky from `lg`, a `<select>` below, labels
    wrap).
  - The SEO tab's second row (`SEO_TABS`) and Keywords' view row are gone; `CalendarViews` has no second row at all.
    The open keyword view heads the content column with what it shows. The header buttons "Tracked keywords" and "All
    keywords" are gone (both are entries of the list).
  - Filters that narrow a list are a bar of chips above it (`components/seo/FilterBar.tsx`): Recommendations' Status
    (with counts) and Category (readable names, e.g. "Low CTR"), and Content audit's Collection (Articles / News, which
    were tabs; `?tab=` stays the address). Internal linking's sort links stay a sort control of its link graph.
  - The keyword table beside the list keeps its Query column readable (`min-w-40`, words break only when longer):
    it broke mid-word once the list took its share of the width.
- **Not changed.** Every filter, form, table, card, action (Generate now, Approve / Reject, evidence, Saved views,
  Export CSV), query, address and empty state; the menu's Keywords and SEO tools groups (D-164).
