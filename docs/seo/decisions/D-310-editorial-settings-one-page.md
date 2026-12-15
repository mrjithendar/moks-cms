## D-310 Editorial settings: one searchable page of expandable sections (admin redesign phase 6, 2026-12-15)

- **Why.** The owner's spec "MOKS-CMS — Admin Navigation and Editorial Workspace Redesign" (approved 2026-12-15),
  section 8: one Editorial Settings page, full width, searchable, vertically stacked expandable sections, no tabs and
  no secondary sidebar; each setting in one canonical place; integration credentials, notification channels and
  infrastructure configuration not duplicated. Before, D-211's ten areas were separate pages chosen from the menu
  (until D-305) and then from a Settings area select.
- **Change.**
  - `lib/editorial-settings.ts`: the spec's sections in its order (General, Content Types, Content Sources, Topic
    Discovery, Topic Validation, Ranking and Scheduling, Content Writing, Research, Images, Quality Controls,
    Publishing, Comments, Editorial Notifications), each a list of entries: existing registry sections (same forms,
    same stores and keys) or panels the page draws. Old area ids map to sections (`OLD_AREAS`), so every saved form,
    link, bookmark and the calendar OAuth callback still lands on the right section.
  - `app/admin/(growth)/calendar/settings/page.tsx` rewritten in place (same address): all sections on one page,
    closed unless the address names one; `components/editorial/EditorialSettingsSections.tsx` draws the search box,
    the sections and each form with its name, description, "Now:" summary, unsaved-changes badge and Cancel changes.
  - The publishing form (`editorial_automation`) is shown in two halves (`EditorialPublishingCard` `part`): policy,
    approval and pause in Publishing; slots, limits and preparation lead in Ranking and Scheduling. Each half reads the
    saved document just before saving and replaces only its own fields, so neither undoes the other.
  - `SettingsAreaFrame` (now only the record pages Content sources, Topic categories, Writing & image profiles) loses
    the Settings area select; its breadcrumb says Editorial Settings. Those pages are linked from their sections.
  - The user guide and code comments name the new sections (Editorial → Editorial Settings → Section → Form).
- **Placement of the duplicates in the phase 1 plan.** Slots and limits: Ranking and Scheduling only. Time zone:
  shown read-only in General (it is site.json's `timeZone`; moving it to Administration is the plan's later step).
  Comments and title templates: still read-only views of Appearance's values (their store is the site config; moving
  that store is follow-up work, and Phase 7's SEO Settings should take Titles & meta templates from Publishing when it
  lands, not draw it twice). Reports (with its recipients) is in Editorial Notifications until recipients move to
  Administration. Lab settings stay in AI settings (read-only infrastructure).
- **Not built here (no placeholders, per the spec).** Diagrams and Lab Verification have no setting in the code and
  are not drawn. Settings the spec lists that do not exist yet: language and default author / category / content type
  as settings; source quality and eligibility per source; validation retry policy and semantic duplicate threshold;
  image captions and descriptions; choosing editorial notification events one by one; editorial lab run controls
  (`FUTURE_EDITORIAL_SETTINGS`).
- **Known follow-ups.** The connected calendar's CalDAV form asks for that calendar's app password: a credential on
  Editorial settings. It was already only here (D-186); moving calendar connections to Integrations belongs with the
  phase 8 cleanup. `lib/content-settings.ts` (the ten areas) is kept for the "Last changed" audit targets and the old
  tests; phase 8 can fold it into `lib/editorial-settings.ts`.
- **Addresses for the menu (phase 2).** No change needed: the menu's Editorial settings link already opens
  `/admin/calendar/settings`; `?group=<area>`, `?tab=`, `?section=` and `/admin/calendar/connect` keep working.
- **Tests.** `tests/editorial-settings-page.test.ts` (sections in order, every content setting exactly once, credentials
  not here, old addresses, the publishing halves), `tests/settings-area.test.tsx` (the page drawn whole: no heading or
  id twice, the asked section open with its message once), `tests/integrations-directory.test.tsx`.
- No database, migration, setting value or deployment change.
