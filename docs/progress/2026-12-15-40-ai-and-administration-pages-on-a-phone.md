## Polish: AI & automation and Administration pages on a phone (D-337, 2026-12-15)

UI plan phase 5b (D-337): page-by-page phone polish of AI & automation and Administration.

- CrewAI console: notices only on the overview and only when something is wrong. Old `?tab=` and `?kind=` links are
  fixed. Flows has one primary button and a More menu on phones (`HeaderActions`). Run details uses AdminHeader and
  puts folded steps after the summary on phones. A skill's page has two sections instead of six boxes. ML models has
  one plain summary per model with the technical table folded, and keeps "Not measured yet".
- Settings and Integrations: one header and one picker box. Integrations' Find, State and Group join that box. Search
  boxes are 44px with a larger clear button.
- API keys and Privacy are card rows (person first). Invoices: figures two to a row, invoice lines readable on a phone.
  Backups has one summary box, System status one list, the Database row browser cards and 40px pager buttons. The
  manual's diagrams and settings tables fit a phone, and the admin loading screen is a plain skeleton.
- Files: `src/app/admin/crewai/{layout,page}.tsx`, `crewai/flows/page.tsx`, `crewai/flows/[name]/page.tsx`,
  `crewai/runs/[id]/page.tsx`, `crewai/config/page.tsx`, `(growth)/automation/skills/registry/[name]/page.tsx`,
  `(growth)/models/page.tsx`, `settings/category-view.tsx`, `api-keys`, `privacy`, `invoices/page.tsx`, `backups`,
  `system`, `database`, `loading.tsx`, `components/admin/{HeaderActions (new),AdminSettingsWorkspace,IntegrationDirectory}.tsx`,
  `components/editorial/WorkspaceNav.tsx`, `components/crewai/config/{ConfigStatus,RepoBrowser}.tsx`,
  `components/guide/parts.tsx`, `components/invoice/InvoiceSheet.tsx`, `lib/user-guide.ts`, and tests
  (settings-area, user-guide-pages, crewai-console, editorial-admin).
- Checks: `npm run docs:check`, `npm run typecheck`, eslint on changed files, and vitest on the related tests
  (settings, crewai, guide, invoices, health, privacy, api keys, admin menus). All pass.
- No setting, no migration. Manual step: none.
