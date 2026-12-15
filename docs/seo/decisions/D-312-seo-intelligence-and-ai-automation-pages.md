## D-312 SEO intelligence and AI & automation: one place per resource, views in one select (redesign phase 7, 2026-12-15)

- **Why.** The owner's spec "MOKS-CMS — Admin Navigation and Editorial Workspace Redesign" (sections 10 and 11, approved
  2026-12-15) puts the existing SEO features into SEO intelligence pages and the existing flows, crews, agents,
  skills, schedules and executions into AI & automation pages: one place per resource, duplicates consolidated, no
  tabs or second sidebars, and no empty pages or invented metrics. LiteLLM stays the model manager; nothing here
  touches model keys or budgets.
- **Views of one menu entry (`src/lib/page-views.ts`).** Pages that show one resource in different ways keep their
  addresses and become views, chosen in one select above the page (`PageViewPicker`, the page picker of D-305):
  - Keywords: All queries, Striking distance, Low CTR, Rising, New, Lost / declining, Cannibalization (filters kept).
  - Content opportunities: Recommendations, Content gaps (`/admin/keywords?view=gaps`).
  - Site audit: Technical health, Content audit, Page insights.
  - Reports: Reports, Search performance, Visitor analytics, Content analytics.
  - AI settings: AI & SEO settings, Categories, Import & export, ML models, Article index.
  Rank tracking, Backlinks, Internal links, AI visibility and Redirects stay single pages. The SEO workspace's list of
  D-168 (`SeoWorkspace`, `seoWorkspaceItems`) is gone; `lib/seo-workspace.ts` keeps the keyword views.
- **Duplicates consolidated.**
  - Reports: `/admin/reports` took in the CrewAI console's report library (same `listReports` records): search,
    category, status, type and date filters, paging, time and LLM cost, files, Email…; Email history is an expandable
    section. The SEO strategy and content performance audits (D-182, `listPerformanceReports`, read by no page until
    now) are the expandable "Strategy and performance audits" section. `/admin/crewai/reports` still renders until it is redirected; New report, Delete and the report form's
    "All reports" now lead to `/admin/reports`.
  - Flows: the editorial workflows' board (D-183) is the expandable "Editorial workflows" section at the top of
    `/admin/crewai/flows` (`#editorial-workflows`), above All flows. `/admin/crewai/workflows` shows the same board
    (`components/crewai/WorkflowBoard.tsx`) until it is redirected.
- **SEO → Calendar.** A recommendation about a query no page ranks for offers Plan in calendar
  (`/admin/calendar?keyword=…#add-calendar-item`), the hook Keywords and content gaps already use.
- **Left to the menu clean-up (phase 8).** Menu entries to drop (each now a view or merged): Content audit, Content
  analytics, Search performance, Visitor analytics, Page insights (SEO); Workflows, CrewAI reports, Categories,
  Import & export, ML models, Article index (AI); with MENU_HOMES to their entry (Site audit, Reports, Flows,
  AI settings). Schedules (`/admin/crewai/schedules`) can become an AI entry. Redirects keeping the query:
  `/admin/crewai/reports` → `/admin/reports`, `/admin/crewai/workflows` → `/admin/crewai/flows#editorial-workflows`.
- **Not built (out of the menu, future work).** SEO overview, Competitors, SEO tools, SEO lab and License pages; a
  separate SEO settings page (needs the AI & SEO settings category split, with the settings work of phase 6).
