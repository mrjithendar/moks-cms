## jithendar.com switches to the system fonts (D-324, 2026-12-15)

**Before:** #550 made "System font" and "System monospace" available, but jithendar.com still used Inter for body and
headings and JetBrains Mono for code, so a first visit downloaded those faces.

**After:** migration `0098_system_fonts.sql` sets the published and draft typography to System font (body, headings)
and System monospace (code), as revision "migration 0098" in Admin → Appearance → History. The server that applies it
clears the page caches on every replica and purges Cloudflare, as a publish does. Rollback:
`src/db/rollback/0098_system_fonts.down.sql`, or restore the revision before it in Appearance → History.

**Files:** `src/db/migrations/0098_system_fonts.sql`, `src/db/rollback/0098_system_fonts.down.sql`,
`src/db/migrate.ts` (`changesAppearance`), `src/instrumentation.ts`, `tests/migration-0098.test.ts`,
`docs/seo/decisions/D-324-system-fonts-live.md`, `docs/APPEARANCE.md`.

**Expected page weight** (measured for #550 on a local build with the jithendar.com content, first visit, gzip):
home (mobile) 405 → 358 KB, /blog 316 → 269 KB, an article with code 397 → 310 KB.
