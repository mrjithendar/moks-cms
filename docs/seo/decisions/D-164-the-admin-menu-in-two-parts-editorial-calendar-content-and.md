## D-164 The admin menu in two parts: Editorial calendar (content and SEO) and Admin settings; content settings only in the calendar (2026-12-04)

- **Why.** The owner's brief ("Refactor the admin UI so that all content-related settings live exclusively inside an
  Editorial Calendar section. Admin Settings must be a completely separate area"): Calendar, Posts, Keywords, Media,
  Pages, Comments and the SEO content tools together, open by default; Dashboard, Users, Billing, Appearance, Tools,
  General Settings and Practice apart, collapsed by default; no content creation, editing or SEO query tools there.
  The menu was one flat list of twelve groups (WordPress order since moks-cms #179), with the SEO pages under AI & SEO and the
  content settings in both Settings → Editorial calendar and the calendar's Settings tab (D-159).
- **Decision.**
  - `lib/admin-menu.ts` `MENU_SECTIONS`: two parts, each a heading that opens and closes its groups. **Editorial
    calendar** (open): Calendar (Calendar, Pipeline, Topics, Results; Review queue, Promotion; Content settings), Posts,
    Keywords (Keyword opportunities and its Striking distance, Content gaps and Cannibalization views as `?view=` links,
    Tracked keywords), Media, Pages, Comments, SEO tools (Content: Recommendations, Content audit, Internal linking,
    Content analytics; Traffic: Search performance, Visitor analytics, Page insights, SEO-AI reports; Authority &
    health: Technical health, Backlinks, AI visibility, Redirects). **Admin settings** (closed): Dashboard, Users,
    Billing, Appearance, Tools, AI & automation, Settings, Practice.
  - **AI & SEO is split.** Its SEO pages are the calendar's Keywords and SEO tools; what is left (CrewAI console,
    Flows, Runs, Crews, CrewAI reports, Categories, Skills, Configuration, ML models, Article index) is **AI &
    automation** under Admin settings: the SEO agent's machinery, not content work. The brief did not place it; this
    was my call, and moving it is one line per page in `MENU_PLACES`. The SEO agent module now owns three menu groups
    (`ai`, `keywords`, `seo`), hidden together while the agent is not set up, as AI & SEO was.
  - **Open and closed.** A part opened or closed is kept in the `admin_nav` cookie (`sections`), so the server draws it
    as it was left. The part holding the current page is open while the person is there; closing it there is allowed
    and remembered. A closed part shows the total of its badges. In the icons-only menu both parts are open.
  - **Content settings only in the calendar.** `CALENDAR_SETTINGS_CATEGORIES` (`editorial`, `content`): `settingsHref`
    and `settingsCategoryHref` for their sections give `/admin/calendar/settings?section=…` (so every form saves back
    there through `flash`), `/admin/settings/editorial|content` redirect there with their query (`calendarSettingsTarget`),
    and the Settings area (menu, overview, category list) does not list them; the overview says where they are.
    "Open in Settings" on Content settings is gone (it would open the same page). The forms, their storage and the
    registry are unchanged (D-106).
  - **The calendar's tabs** get an **SEO** tab between Results and Settings: its row is Keywords, Recommendations,
    Content audit, Internal linking and Content analytics (D-159 had them under Settings, but they are where content
    is planned from, not settings). Settings keeps Content settings, Content sources, Content topics and Profiles &
    playground. Tracked keywords shows the SEO row too.
  - **Planning against keywords.** A calendar item has a **target keyword** (`brief.primaryKeyword`, the field the
    planning crew (D-151), the writer and the publish checks already used): Add an item has a Target keyword field,
    the item's Brief can set or change it, the item shows it with a link to Keywords (`?q=`), and Keywords has **Plan
    in calendar** per query (`/admin/calendar?keyword=…`, the form starts with it). Draft new article now stores the
    query as the target keyword too. **Day view** beside Month and Week (`?view=day&day=`); a day's number opens it.
  - Labels that named a moved page ("AI & SEO → Flows", "→ Redirects", "→ Content sources"…) say where it is now.
- **Not changed.** Every page keeps its address (the Keywords page is still `/admin/keywords`; no redirect is needed
  because AI & SEO never had addresses of its own); roles (the layout still decides who sees what); `/admin` is still
  the Dashboard and where sign-in lands (Editorial calendar is the first part and open, Calendar its first entry);
  the admin bar; Appearance.
