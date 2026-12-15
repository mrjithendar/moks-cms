## D-317 AI & automation sub-items: Configuration, Editorial workflows, Schedules, Categories, Your skills and AI settings' pages as pages of their own (owner's request, 2026-12-15)

- **Why.** After D-315 gave the Calendar sub-items, the owner asked for the same in every menu group: long pages that
  need a lot of scrolling and drop-downs that switch between whole pages (D-312's "AI settings" page picker) were the
  complaint. Still no horizontal tabs, no new flows, services or settings: every sub-page shows a part that existed.
- **Menu.** In AI & automation (`src/lib/admin-menu.ts`, `parent`), drawn indented under their entry and always shown:
  Overview → Configuration (`/admin/crewai/config`); Flows → Editorial workflows (`/admin/crewai/workflows`), Schedules
  (`/admin/crewai/schedules`); Crews → Categories (`/admin/crewai/categories`); Skills → Your skills
  (`/admin/automation/skills/custom`); AI settings → SEO rules (`/admin/settings/ai-seo/seo-rules`), Search engines
  (`…/search-engines`), ML & retrieval (`…/ml-retrieval`), ML models (`/admin/models`), Article index
  (`/admin/article-index`). Agents and Executions have none. Each sub-page marks itself current; `/admin/models/labels`
  marks ML models. The SEO agent module still owns the whole group, sub-items included.
- **Pages.** Flows is the "All flows" catalog only; Editorial workflows is the `WorkflowBoard` that was the expandable
  section at its top. Skills keeps the "Versioned skills" registry table; Your skills is the `SkillsManager` that was
  its second section. AI settings keeps its AI configuration (agent limits, run history, Ask the Blog, MCP, Lab); its
  other headings are pages of their own inside the settings category (`SETTINGS_PARTS` in `src/lib/settings-areas.ts`,
  route `src/app/admin/settings/[category]/[part]`, drawn by the category page's own view, now
  `src/app/admin/settings/category-view.tsx`): SEO rules (scoring, internal links & submission, crawler, schedules),
  Search engines (robots.txt, verification, IndexNow), ML & retrieval (ML, Hybrid RAG). A page of one heading draws no
  heading above its sections; the Section select lists every section of AI & SEO under the name of its page, and the
  settings search links each to its page. "N more settings belong to the SEO agent" is counted per page.
- **Page picker.** The `ai-settings` group of `src/lib/page-views.ts` is removed, and the picker with it from AI & SEO
  settings, Categories, Configuration, ML models and Article index; their `MENU_HOMES` lines are dropped.
- **Without the SEO agent.** The group is not drawn. Robots.txt, verification, IndexNow and Hybrid RAG work without the
  agent and stay reachable from Settings → AI & SEO: its Section select links to their pages, and the page lists "More
  AI & SEO settings" (Search engines, ML & retrieval).
- **Old addresses.** `settingsHref()` and `movedTo()` give each moved section its page; `/admin/settings/ai-seo?section=`
  for a section on another page, and an old category name with such a section, redirect there with the rest of the
  query (`ok`, `error`, `q`) kept (`settingsSectionTarget`). An unknown page under a category opens the category.
  `/admin/crewai/workflows` is a page again instead of redirecting to `/admin/crewai/flows#editorial-workflows`
  (`src/lib/legacy-ai-addresses.ts`); a bookmark of that anchor is sent on in the browser
  (`components/crewai/OldWorkflowsAnchor.tsx`), because a fragment never reaches the server. Links in the app and the
  user guide point to the new pages. `lib/news/old-addresses.ts`'s `#content-switch` is left as it was.
- **No** migration, setting or deployment change.
