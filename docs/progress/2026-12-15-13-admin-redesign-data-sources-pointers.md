## Admin redesign clean-up: no more pointers to "Settings → Data sources" (Phase 8, 2026-12-15)

- The Phase 1 plan found pages pointing to a "Settings → Data sources" page that no longer exists (D-154 split it).
  Fixed in Keywords, Rank tracking and Backlinks, the topic discovery and research checks settings, the PageSpeed line of
  the integrations status, the DataForSEO error messages (discovery, web research, the keyword job) and the user guide:
  DataForSEO is Settings → Integrations → DataForSEO, the Google properties and PageSpeed are Settings → Integrations →
  Search Console & GA4, X topic spikes are Editorial Settings → X topic spikes.
- New `tests/settings-pointers.test.ts` fails if the old place is named again. Reports' duplicate (`/admin/crewai/reports`)
  was resolved by #537, so both leave the duplicate list in `docs/ADMIN_REDESIGN_CLEANUP.md`.
- Wording only: no setting, address, database, migration or deployment change. Manual step after merge: none.
