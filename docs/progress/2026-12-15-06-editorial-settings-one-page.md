## Editorial settings as one page (D-310, admin redesign phase 6, 2026-12-15)

- New: `src/lib/editorial-settings.ts` (sections and entries, old addresses),
  `src/components/editorial/EditorialSettingsSections.tsx` (search, sections, entries),
  `tests/editorial-settings-page.test.ts`.
- Rewritten in place: `src/app/admin/(growth)/calendar/settings/page.tsx` (same address).
- Changed: `src/components/editorial/EditorialPublishingCard.tsx` (`part`: policy or schedule half, merged with the
  saved document on save), `src/components/editorial/SettingsAreaFrame.tsx` (no area select), user guide
  (`src/lib/user-guide.ts`: new Editorial settings entry, menu FAQ, section names), section names in code comments and
  help text, `docs/ADMIN_MENU.md`, D-310.
- Tests updated: `tests/settings-area.test.tsx`, `tests/integrations-directory.test.tsx`.
- No database, migration or deployment change. Manual step after merge: none.
