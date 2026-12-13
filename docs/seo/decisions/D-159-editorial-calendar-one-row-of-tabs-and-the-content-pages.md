## D-159 Editorial calendar: one row of tabs, and the content pages under its Settings tab (2026-12-04)

- **Why.** The owner asked for the calendar's tabs as "scheduled unscheduled published all pipeline topics results",
  then a Settings tab after Results with Content settings, Content sources, Topics, Profiles & playground, Content
  analytics, Keywords, Recommendations, Content audit and Internal linking below it, deleted from AI & SEO. The page
  had two rows of tabs (D-155's views, then the phases), and those eight pages were AI & SEO → Content.
- **Decision.**
  - One row: Scheduled · Unscheduled · Published · All (phase filters of the calendar's list, with counts) | Pipeline ·
    Topics · Results · Settings (pages). The calendar opens on Scheduled; `?phase=all` is All. It scrolls sideways
    where it does not fit and brings the current tab into view.
  - Settings has a second row: **Content settings** (`/admin/calendar/settings`), then the eight pages at their old
    addresses. "Topics" there is labelled **Content topics** (the classifier's topics), so it is not mistaken for the
    Topics tab (topic discovery) in the row above.
  - "Inside settings everything should be tabbed" (owner): Content settings has a tab per group of Settings →
    Editorial calendar (Topic discovery, Editorial planning, Article generation, Publishing & scheduling, Promotion,
    Reports & history), then Content & publishing; inside a group, a tab per section, one form at a time
    (`?tab=<group>`, `?section=<id>`). The forms are Settings' own renders (`app/admin/settings/sections`), so every
    setting is still stored and edited by one implementation (D-106); Settings → Editorial calendar shows the same
    ones. A form that saves through a server action still returns to its Settings address afterwards (unchanged).
    The calendar's links to its settings (header Settings button, the publishing policy banner, Topics and Results)
    now open these tabs (`calendarSettingsHref`).
  - The eight pages are no longer menu entries (`app/admin/layout.tsx`, `lib/admin-menu.ts`); while one is open the
    menu marks Editorial calendar as current (`MENU_HOMES`). The menu's filter no longer finds them by name; the
    calendar's Settings tab and the user guide do. AI & SEO keeps Flows & crews, Traffic, Authority & health, and
    Models & data.
- **Not changed.** The pages, their addresses, APIs and settings, and the Settings area itself.
