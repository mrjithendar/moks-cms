## The admin menu in two parts: Editorial calendar and Admin settings; content settings only in the calendar (D-164, 2026-12-04)

- **Why.** The owner's brief: all content-related settings only inside an Editorial Calendar section, Admin Settings a
  separate area (collapsed by default) with no content creation, editing or SEO query tools; Keywords, content gaps,
  cannibalization and the other SEO content tools reachable only inside Editorial Calendar; the calendar able to
  schedule posts against keywords; month, week and day views.
- **What changed.**
  - Sidebar (`lib/admin-menu.ts`, `components/admin/AdminNav.tsx`): two parts, each a heading that opens and closes
    its groups. **Editorial calendar** (open): Calendar, Posts, Keywords, Media, Pages, Comments, SEO tools.
    **Admin settings** (closed): Dashboard, Users, Billing, Appearance, Tools, AI & automation, Settings, Practice.
    The choice is kept in the `admin_nav` cookie (`sections`); the part holding the current page is open; a closed
    part shows its badge total; in the icons-only menu both are open. Filter menu also matches a part's name.
  - AI & SEO split: Keywords (Keyword opportunities, Striking distance, Content gaps, Cannibalization, Tracked keywords)
    and SEO tools moved to the calendar; the rest is **AI & automation**. The SEO agent module owns `ai`, `keywords`
    and `seo`. Labels that named a moved page ("AI & SEO → Flows", "Settings → Editorial calendar → …") say where it
    is now.
  - Content settings only in the calendar: `settingsHref`/`settingsCategoryHref` for Editorial calendar and Content &
    publishing give `/admin/calendar/settings…` (forms save back there), `/admin/settings/editorial|content` redirect
    there with their query (`calendarSettingsTarget`), and the Settings area no longer lists them (one pointer card).
    Fixed on the way: `movedTo` would have built `?tab=content?section=…` for a Content & publishing section.
  - Calendar tabs: a new **SEO** tab (Keywords, Recommendations, Content audit, Internal linking, Content analytics);
    Settings keeps Content settings, Content sources, Content topics, Profiles & playground. Tracked keywords shows the
    SEO row. No "Open in Settings" on Content settings (it is the only home now).
  - Target keyword: Add an item has a Target keyword field (`primaryKeyword`, stored in the brief the planning crew,
    the writer and the publish checks already read), the item's Brief edits it, the card shows it with a link to
    Keywords (`?q=`). Keywords has **Plan in calendar** per query (`/admin/calendar?keyword=…`); Draft new article
    stores the query as the target keyword. Day view (`?view=day&day=`), opened from a day's number.
- **Files.** `src/lib/admin-menu.ts`, `src/components/admin/AdminNav.tsx`, `src/components/admin/menu-icons.tsx`,
  `src/app/admin/layout.tsx`, `src/lib/modules.ts`, `src/components/admin/ModuleGate.tsx`, `src/lib/settings-areas.ts`,
  `src/app/admin/settings/page.tsx`, `src/app/admin/settings/[category]/page.tsx`,
  `src/app/admin/(growth)/calendar/page.tsx`, `src/app/admin/(growth)/calendar/settings/page.tsx`,
  `src/components/editorial/CalendarViews.tsx`, the SEO pages' tab rows (`keywords`, `keywords/tracked`,
  `recommendations`, `content-audit`, `links`, `content/analytics`), `src/components/seo/NewCalendarItem.tsx`,
  `src/components/seo/CalendarItemFields.tsx`, `src/components/seo/KeywordTable.tsx`, `src/lib/seo-intel/calendar.ts`,
  `src/app/api/admin/seo/calendar/route.ts`, `src/app/api/admin/seo/keywords/actions/route.ts`, `src/lib/user-guide.ts`,
  label-only edits in ~70 files, tests (`admin-nav`, `crew-jobs-admin`, `settings-area`, `integrations-directory`,
  `runtime-settings-pages`, `editorial-settings`, `editorial-views`, `crewai-catalog-ui`, `seo-intel-api`),
  `docs/ADMIN_MENU.md`, `docs/SETTINGS.md`, `docs/seo/DECISIONS.md` (D-164), `AGENTS.md` (rule 10's path).
- **Commands.** npx tsc --noEmit: pass. npm run lint: 0 errors (6 warnings in reports/, unchanged code). vitest (SITE_CONFIG_DIR=tests/fixtures/site, content/ copied): 2109 passed, 1 failed = tests/site-files.test.ts, which needs SITE_CONFIG_DIR unset and passes alone without it (5/5). next build: not run locally (CI builds).
- **Not changed / open.** Page addresses (no redirects needed: AI & SEO never had addresses of its own); roles; `/admin`
  is still the Dashboard and where sign-in lands. The SEO agent's own log lines still say "Settings → Editorial
  calendar → …" (left out so this change does not rebuild the agent image).
- **Checked in Chrome** (next dev, seeded PGlite, Playwright) at 1440, 1024 and 390 px: /admin/calendar, /admin,
  /admin/keywords?view=gaps, Content settings, /admin/settings and /admin/settings/editorial (redirects to the
  calendar): no horizontal scroll; Editorial calendar open, Admin settings closed except on its own pages.
