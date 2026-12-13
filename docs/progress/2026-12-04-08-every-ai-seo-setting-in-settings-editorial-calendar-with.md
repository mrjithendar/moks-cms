## Every AI & SEO setting in Settings → Editorial calendar, with service status (2026-12-04, D-149)

- **What changed.**
  - The AI & models, SEO agent, Assistants, Search & SEO and Content & publishing categories, plus Hybrid RAG and X
    API, are one category, Editorial calendar, under the brief's nine headings (drawn in the Settings navigation).
  - Old category addresses redirect with their query, and `/admin/calendar/settings` opens the category.
  - Every in-app link and breadcrumb names the new place.
  - A Service status panel at the top shows LiteLLM, the SEO agent, X, GSC, GA4, DataForSEO, Hybrid RAG and Reddit:
    state, last worked, last test, and Test.
- **Files.**
  - Settings registry and pages: `src/lib/settings-areas.ts`, `src/app/admin/settings/[category]/page.tsx`,
    `src/components/admin/SettingsHub.tsx`, `src/app/admin/(growth)/calendar/settings/page.tsx`.
  - Service status: `src/lib/editorial/integrations.ts`, `src/components/editorial/EditorialIntegrations.tsx`,
    `src/app/api/admin/editorial/integrations/test/route.ts`.
  - Links and breadcrumbs in about 60 files: `src/**` and `seo-agent/app/mcp/admin.py`.
  - Guide: `src/lib/user-guide.ts`, `src/lib/user-guide-settings.ts`, `src/components/guide/GuideBrowser.tsx`.
  - Docs: `docs/SETTINGS.md`, `docs/ADMIN_MENU.md`, and path mentions in `docs/**`.
  - Tests: `tests/editorial-settings.test.ts` (new); `tests/settings-area`, `seo-settings-ui` and `admin-nav` updated.
- **Manual steps.** None. Bookmarks to the old categories redirect.
