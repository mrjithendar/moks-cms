## D-324 jithendar.com uses the system fonts (2026-12-15)

- **Why.** #550 added "System font" and "System monospace" to Admin → Appearance → Typography (they download nothing:
  about 47 KB less on the home page and 87 KB less on an article with code). The owner asked for the lighter fonts to be
  applied from our side rather than picked in the admin ("implement lighter fonts from your end").
- **Change.** Migration `0098_system_fonts.sql` sets `theme.fonts` to body and heading `system`, code `system-mono`, in
  the published settings (as a new revision, "migration 0098", so Appearance → History lists it and can restore the
  fonts from before) and in the draft (so publishing an older draft does not bring the web fonts back; the draft's
  other unpublished changes are kept). Rows that already use these fonts, and a site that never published its
  appearance, are left alone. Nothing else in the settings changes. The defaults for a new site stay Inter and
  JetBrains Mono.
- **Caches.** The server that applies the migration clears every replica's cached settings and pages (cache bus,
  "settings") and purges Cloudflare (everything), as a publish from Admin → Appearance does
  (`changesAppearance` in `src/db/migrate.ts`, called from `src/instrumentation.ts`).
- **Rollback.** `src/db/rollback/0098_system_fonts.down.sql` (manual) puts back the fonts of the revision before the
  migration's, as another revision; or restore that revision in Admin → Appearance → History.
- **Tests.** `tests/migration-0098.test.ts`: published and draft changed, everything else kept, revision added, no
  web font left in the theme CSS, idempotent, rollback.
