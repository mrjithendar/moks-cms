## Content export and import: Markdown or JSON, drafts only (2026-12-03, owner plan P18, D-138)

- **What changed.** New admin page **Tools → Export & import** (`/admin/export`). **Export:** choose collections
  (Articles, News, Projects, Pages), post statuses, a date range (editorial days) and Markdown or JSON; the zip holds one
  file per post and page with every field (front matter derived from the `post`/`page` columns, less a listed few and
  anything secret- or person-named), `categories.json`, `tags.json`, `authors.json` (public profile only),
  `redirects.json` (with the 410 `gone` flag, never `createdBy`) and `media/manifest.json` (URLs), under a versioned
  `manifest.json` (`moks-cms-content-export` v1, docs/CONTENT_EXPORT.md). Without media files it streams straight to
  the browser; **with media files** it is a background job (kind `content_export`, own 15 s loop) writing to the media
  bucket under `jithendar/www/tmp/exports/`, with progress and Stop, a presigned Download link valid 15 minutes per
  click, and the archive deleted after 24 hours. The option is disabled with a message without media storage.
  **Import:** the same zip (≤10 MB); every post becomes a new draft (no publication date; taken slugs get `-imported`,
  reported), pages go to the trash (they have no draft state), missing categories are created from `categories.json`,
  no account is created (unknown bylines → the importing admin), redirects and media files are not imported; per-file
  report. Admin only (demo accounts read-only); audited `content.export`, `.request`, `.cancel`, `.download`,
  `content.import`, `page.import`.
- **Files.** New: `src/lib/content-export/{format,export,jobs,import}.ts`, `src/app/admin/export/{page,actions,ExportForm,ExportActivity,ImportForm}.tsx`,
  `src/app/api/admin/content-export/{route,[id]/route,[id]/download/route}.ts`, migration
  `0065_content_export.sql` (+ rollback), `docs/CONTENT_EXPORT.md`, `tests/content-export.test.ts`. Changed:
  `src/db/schema.ts` (`contentExport`), `src/lib/posts.ts` (`createPost` takes `authorId` for an admin),
  `src/lib/storage.ts` (`presignGet` disposition), `src/lib/scheduler.ts` (export loop), `src/lib/backup/catalog.ts`
  (table excluded from backups), `src/lib/privacy/inventory.ts` + `docs/PRIVACY.md` (`content_export.requested_by_id`
  anonymised), `src/lib/{audit,audit-query,admin-menu,user-guide}.ts`, `src/app/admin/layout.tsx`,
  `tests/privacy.test.ts` (an export row in the erasure test). Docs: BACKUPS, MEDIA, ADMIN_MENU, settings/admin-ui, D-138.
- **Commands (local, Node 26).** `vitest run --maxWorkers=2` (full suite, after the rebase onto #278): 169 files passed,
  1 skipped; 1,886 tests passed, 1 skipped (`tests/content-export.test.ts` 12/12). `npm run lint`: 0 errors (the 6
  existing warnings in `src/lib/reports/`). `npm run typecheck`: pass. `next build`: not run locally (CI's image job
  builds the PR).
- **Manual steps.** None required. The archive deletion relies on the app (24 h); the bucket's lifecycle rule for
  `jithendar/www/tmp/` (docs/MEDIA.md) is the backstop and should already exist.
