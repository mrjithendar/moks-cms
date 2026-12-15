## Admin redesign clean-up after Editorial settings (Phase 8, 2026-12-15)

- Removed `src/components/editorial/SettingsPanels.tsx`: nothing imports it since Editorial settings became one page
  of sections (D-310, #529).
- Removed exports used nowhere: `settingsGroupMeta` (`src/lib/settings-areas.ts`), `SUMMARISED_SECTIONS`
  (`src/lib/editorial/settings-summaries.ts`), `editorialSettingsSaved` (`src/lib/editorial/settings.ts`).
- `docs/ADMIN_REDESIGN_CLEANUP.md`: what #527 and #529 removed; the Editorial settings rows marked done; publishing
  slots and daily limits now have one home (Ranking and Scheduling).
- No page, address, setting, database, migration or deployment change. Manual step after merge: none.
