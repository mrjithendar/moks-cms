## D-166 Editorial calendar → Settings: one workspace with a vertical list of groups, no rows of tabs (2026-12-04)

- **Why.** The owner's brief: the Content Settings page had four levels of horizontal navigation (the calendar's tabs;
  Content settings / Content sources / Content topics / Profiles & playground; the groups; a tab per section) and
  settings were hard to find. Wanted: one settings workspace, a vertical secondary navigation, no nested horizontal
  tabs, every existing setting and behaviour kept, at most Editorial calendar → Settings → group → section.
- **Decision.**
  - `src/lib/content-settings.ts` is the one list of groups: the six headings of the Editorial calendar category
    (Topic discovery, Editorial planning, Article generation, Publishing & scheduling, Promotion, Reports & history)
    under "Editorial workflow"; Content & publishing, Content sources, Content topics and Profiles & playground under
    "Content". The settings groups take their sections from the registry (lib/settings-areas.ts), so a new content
    setting needs no navigation change; a test fails when a content setting has no group or two.
  - `/admin/calendar/settings?group=<id>` draws all of a group's sections one after the other (each section loads and
    saves on its own, as before). `?section=<id>` opens its group, scrolls to it and shows a saved form's message in
    it; `?tab=` (D-159) still opens a group. Content sources, Content topics and Profiles & playground keep their
    pages and addresses and are drawn in the same workspace (`ContentSettingsWorkspace`), not moved into the settings
    page, so their records, routes and APIs are untouched.
  - Navigation: from `lg` a sticky, independently scrolling list (13 rem, 15.5 rem from `xl`; labels wrap, never
    clipped) with the open group's sections under it as in-page links; below `lg` one `<select>`. It reuses the
    Settings area's nav styles and its unsaved-changes guard (`UnsavedChangesBoundary`, `useMayLeave`), which the
    calendar page did not have before: forms that report unsaved changes now make leaving a group ask first.
  - One heading per section: the page's, or none when the render draws its own (`SectionImpl.ownHeading`: the
    runtime-settings groups, the overviews, Image & video generation, Content fetching, Promotion, X topic spikes,
    AI alt text); a group of one section shows one heading for both. A test renders every content section and fails
    on a title drawn twice or an element id used twice.
  - Profiles & playground: writing profiles (with the A/B playground) then image profiles, one after the other; they
    were two tabs of one editor (`ProfileStudio` now takes a `kind`).
  - Without a group in the address the page opens on the first group with something to show; without the SEO agent its
    groups say why they are empty and link to its set-up.
  - Removed the Newsroom-era tab strip that `app/admin/(growth)/content/layout.tsx` drew above every /admin/content/*
    page (`ContentNav`: Content sources · Topics · Profiles & playground · Content analytics · Content flows ↗), a
    second row of tabs found during the browser check; its one link not reachable otherwise (Content flows) is a
    button on Content sources. `SettingsForm` in single-area mode (`only`, every section) no longer reserves 96 px
    under its save bar, which left a gap between stacked sections.
- **Not changed.** Every form, field, validation, API and store; the calendar's own tabs and the SEO tab's row; the
  Settings area; the groups' and sections' names (from the registry). Not invented: the brief's example sub-items
  (Keyword research, Trending topics…) were mapped onto the sections that exist (table in docs/ADMIN_MENU.md).
