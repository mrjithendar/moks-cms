## D-337 Polish: AI & automation and Administration pages on a phone (UI plan phase 5b, 2026-12-15)

**Asked.** The owner approved the site-wide UI and UX plan and asked for every phase ("Proceed with all phases",
"Expedite progress", "You go with your recommendations"). Phase 5b is the page-by-page polish of AI & automation and
Administration for a phone of about 390px. Two hard rules hold: no tabs, no made-up figures.

**Found.** Every CrewAI console page started with an "Agent online" line and, without run history, a migration notice.
The overview linked to `?tab=` addresses that only redirect now. Flows had four header buttons. A run's page put the
step list above the summary on a phone and drew its own header. A skill's page was six boxes. ML models showed a
technical table for each model and no plain summary. Settings stacked three headers ("Settings", the picker box, the
category's heading). Integrations had a second filter box under the picker. Search boxes were 36px with a 20px clear
button. Backups had four summary boxes and System status one table per check group. The Database row browser and the
invoice lines scrolled sideways, and so did the manual's diagrams (at least 640px) and settings tables (560px). The
admin loading screen drew figure boxes most pages do not have.

**Done.**

- CrewAI console: the layout draws no notice. The overview alone says when the SEO agent is off or run history needs
  migration 0036, and says nothing when all is well. Old links fixed: Configuration's `#repository` and `#history`,
  the configuration counts open Skills, Agents and the repository's Crews or Tools group (`?group=` now opens
  RepoBrowser on it), and a flow page's content-flows link uses `?category=content`.
- Flows: new `HeaderActions`. New flow is the primary button; Executions, Schedules and New content flow fold under
  More on a phone (`<details>`, 44px rows) and stay buttons from 640px.
- Run details: `AdminHeader` with breadcrumbs, status and run facts. On a phone the steps follow the summary, folded
  as "Steps (n)" with 40px rows. From `lg` they are still the side column.
- Skill details: two sections. "This skill" holds status and the toggle, the details, and the versions and audit
  trail folded. "Use and testing" holds where it was used and the preview and test.
- ML models: each card says what the model does and one plain sentence on where it stands, built only from recorded
  facts (in use or not, last trained, examples, beat the rule or not, review, stale output). The numbers, the
  model-against-rule table and earlier versions are under Technical details. The A/B rate still says "Not measured yet".
- Agents, Schedules, Configuration: they use the shared `Table` (cards on a phone). No hand-made tables found.
- Settings: one header, the open group's (or page's) name and description. A page of AI & SEO has a link to its
  category above it, and how Settings works is under "How this works". The picker box is the only box. On
  Integrations it also holds Find, State and Group (`WorkspacePickerSlot` portals them in) and has no Section select,
  since Group does that job. Both search boxes are 44px with a 36px clear button.
- API keys and Privacy: headings over the tables, the person first in privacy rows so each phone card is named by
  whose data it is, `sr-only` actions headers, tokens instead of slate.
- Invoices: figures two to a row, 40px filter chips. On a phone each invoice line reads description, then
  "qty × unit price" and the amount. The table is kept from 640px and in print. This applies to the client's page too.
- Backups: one summary box. System status: one list of every check by group, problems first, with the counts as
  `Stat` figures and standard buttons.
- Database: on a phone each row is a card of column and value lines (long values clamped to three lines). The pager
  buttons are 40px and the table is kept from 640px.
- User manual: diagrams fit the column (tap to open full size). On a phone each setting reads name, what it does,
  "Default: …".
- Admin `loading.tsx`: a header outline and one list of six rows.
- User guide updated (Settings, Integrations, Flows, System status, ML models). Tests updated for the new headers.

**Not done here.** No setting, no migration, no menu change. Phase 3 and 5a pages are other work.
