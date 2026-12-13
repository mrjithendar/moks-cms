## D-211 Editorial menu with an expandable Settings item, and Settings in ten areas (2026-12-13, KAN-60, KAN-62)

- **Problem.** The menu part was called "Editorial calendar", its Calendar entry mixed headings (Review & promote,
  Settings) and Connected calendar was a page of its own. Content settings (D-166) was one workspace with its own
  vertical list of ten groups that mixed workflow steps with record pages, and every group drew all its sections open,
  one after the other. The owner asked (KAN-60 with KAN-65–67, KAN-62 with KAN-72–77) for one expandable Editorial
  section with an expandable Settings item listing every settings area, and for Settings to be reorganised like an
  enterprise application.
- **Decision.**
  - **Menu (KAN-60, KAN-65, KAN-66).** The part is **Editorial**. Its Calendar entry lists Calendar, Topics,
    Pipeline, Results, Review queue, Promotion and **Settings ▸**. Settings expands in the sidebar to the ten areas (a
    third level, `MENU_CHILDREN` in `lib/admin-menu.ts`): a button with `aria-expanded`/`aria-controls`, the areas in
    a list under it. The open group and the open items are kept in the `admin_nav` cookie (`group`, `open`; the group
    was in localStorage before and is carried over once); the group and item holding the current page open by
    themselves. Arrow keys move between rows (Up/Down/Home/End) and open or close (Right/Left; Left on an area goes
    back to Settings). Menu search finds every area ("Settings: <area>", under "<group> → Settings"). Any settings
    address, including `?section=` and old group names, marks its area current; the Library's record pages mark
    Library.
  - **Settings (KAN-62, KAN-72–76).** Content settings is **Settings**, in ten areas: Calendar & connections, Topic
    discovery, Validation & planning, Research & writing, Images & media, Publishing & approval, Promotion, Reports &
    history, Content defaults, Library (Content sources, Topic categories, Writing & image profiles). Sections are
    regrouped only (table in docs/ADMIN_MENU.md); no setting is added, removed or changed. Each area page: a header with
    its name, what it holds, "Last changed by X on date" (newest audit-log row for the area's targets) and a search box;
    then each section in a collapsible panel, the first (or the one `?section=` names) open, a collapsed header showing
    a summary of its values, an "Unsaved changes" badge and Cancel changes per panel, and the saved message in its
    panel. Connected calendar is a panel of Calendar & connections, with the editorial time zone (read only).
    `ContentSettingsWorkspace` and `ContentSettingsNav` are removed.
  - **Old addresses.** `?group=`/`?tab=` with an old group name redirect to the new area keeping the rest of the
    query; `/admin/settings/editorial|content` as before; `/admin/calendar/connect` redirects to
    `?group=calendar` with its query, and the calendar OAuth callback returns there. `calendarSettingsHref(section)`
    and `settingsHref(id)` are unchanged.
  - **Wording (KAN-67).** "Editorial calendar → …" is "Editorial → …" in the admin, the user guide, comments, docs
    and the agent's log lines; content-settings paths name their area ("Editorial → Settings → Library → Content
    sources").
- **Choices made in building it.** Save stays each section's own button (sections save independently, as before);
  Cancel puts a panel's forms back by drawing them again. Summaries exist for eight sections (publishing policy,
  stuck items, research checks, ranking, validation, discovery, draft images, quality review); the others show their
  description. "Last changed" is shown only for areas whose saves the audit log records with a known target (none for
  Reports & history and Library); the line is left out when there is no row.
- **Not changed.** No migration, setting id, store, value or flow. Agent strings that name non-content settings
  ("Settings → Editorial calendar → Hybrid RAG" and similar) were already wrong before and are left for a later pass.
