## D-149 Every AI & SEO setting is in Settings → Editorial calendar, under nine headings, with service status at the top (2026-12-04)

- **Why.** The owner's editorial automation brief (2026-12-04) asks for the AI & SEO settings to live in one Editorial
  calendar settings section, organised by purpose, with connection status, tests and last successful sync. Until now
  they were spread over five categories: AI & models, SEO agent, Assistants, Search & SEO, and Content & publishing,
  plus Hybrid RAG and X API under Integrations.
- **Decision.**
  - Those sections now belong to the category `editorial` ("Editorial calendar"). The registry stays
    `lib/settings-areas.ts` (D-106 stands: one Settings area, one home per knob).
  - A section's `subgroup` places it under one of `EDITORIAL_SUBGROUPS`: General automation; Social media and trend
    sources; News discovery; SEO and keyword research; ML and topic ranking; Article generation; Image generation;
    Publishing and scheduling; Notifications and monitoring. The Settings navigation draws these as headings.
  - Section ids, stores, values and module gating are unchanged: the SEO agent's sections are still listed only while
    it is set up, and the web app's own sections always are.
  - Old category addresses redirect with their query (`CATEGORY_ALIASES`, checked before the 404 in
    `app/admin/settings/[category]`). Old section addresses keep working through `OLD_ADDRESSES`.
  - `/admin/calendar/settings` redirects into the category.
  - Every link and breadcrumb in the code now names Editorial calendar. This includes MCP's documentation URL in the
    agent and the e-mail link to Agent limits.
- **Service status.** The top of the category lists LiteLLM, the SEO agent, X API, Search Console, GA4, DataForSEO,
  Hybrid RAG and Reddit (`lib/editorial/integrations.ts`). For each it shows:
  - its state (ok, degraded, down, not configured) and why;
  - when it last worked, from the existing checks and sync history;
  - the last test, with a Test button where a live check costs nothing:
    - LiteLLM: `/models`;
    - the agent: a fresh probe;
    - GSC/GA4: the existing test;
    - DataForSEO: the free `appendix/user_data` endpoint;
    - rag-api: an authenticated GET;
    - Reddit: the existing test.
  - X has no Test yet: which endpoints the account may call is the capability probe of the topic discovery PR.
  - The checks run in parallel with 5-second limits. Results are kept in setting `editorial_integration_tests`.
  - Tests are audited as `editorial.integration.test`. No credential is returned or logged.
- **Not changed.** Field-level moves (e.g. X topic spikes out of Data sources into X API) and the SEO document's tabs.
  Those need a section list for `SettingsForm` and come with the PRs that add their new fields.
